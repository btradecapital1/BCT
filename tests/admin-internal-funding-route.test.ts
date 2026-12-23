import {AccountMode,FundingStatus,FundingType,Prisma} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireAdmin:vi.fn(),requireFinancialReviewer:vi.fn(),assertActiveBankReviewer:vi.fn(),
	assertActiveBankAdmin:vi.fn(),
	transaction:vi.fn(),
	userFindUnique:vi.fn(),
	ensureUserLedger:vi.fn(),
	ensureSystemAccount:vi.fn(),
	postGrossCreditWithFee:vi.fn(),
	balance:vi.fn(),
	roundUsdAmount:vi.fn(),
	createNotification:vi.fn(),
	sendSupportEmail:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireAdmin:mocks.requireAdmin,requireFinancialReviewer:mocks.requireFinancialReviewer}));
vi.mock('@/lib/db',()=>({db:{$transaction:mocks.transaction,user:{findUnique:mocks.userFindUnique}}}));
vi.mock('@/lib/ledger',()=>({
	ensureUserLedger:mocks.ensureUserLedger,
	ensureSystemAccount:mocks.ensureSystemAccount,
	postGrossCreditWithFee:mocks.postGrossCreditWithFee,
	balance:mocks.balance,
	roundUsdAmount:mocks.roundUsdAmount,
}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification}));
vi.mock('@/lib/email',()=>({
	emailDeliveryStatus:(delivery:{sent:boolean;reason?:string})=>delivery.sent?'sent':delivery.reason==='not-configured'?'not-configured':'failed',
	sendSupportEmail:mocks.sendSupportEmail,
}));
vi.mock('@/lib/production-policy',()=>({validateDepositApproval:vi.fn()}));
vi.mock('@/lib/platform-bank',()=>({assertActiveBankAdmin:mocks.assertActiveBankAdmin,assertActiveBankReviewer:mocks.assertActiveBankReviewer}));

import {PATCH} from '@/app/api/admin/funding/route';

const transactionId='funding-internal-1';
let currentFunding:Record<string,unknown>;
type ModelMock=Record<string,ReturnType<typeof vi.fn>>;
let tx:{fundingRequest:ModelMock;auditLog:ModelMock;user:ModelMock;$queryRaw:ReturnType<typeof vi.fn>};

function reviewRequest(decision:string,extra:Record<string,unknown>={}){
	return new Request('https://aurevia.test/api/admin/funding',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({id:transactionId,decision,...extra})});
}

function makeRequest(overrides:Record<string,unknown>={}){
	return {
		id:transactionId,userId:'user-1',type:FundingType.DEPOSIT,method:'Internal REAL deposit request',
		amount:new Prisma.Decimal('42.50'),currency:'USD',network:null,transactionReference:'user-note-123',
		status:FundingStatus.PENDING_REVIEW,accountMode:AccountMode.REAL,receiptKey:'user-1/123e4567-e89b-42d3-a456-426614174000.png',
		verifiedAt:null,creditedAmount:null,creditedCurrency:null,settlementReference:null,updatedAt:new Date(),
		approvalInitiatedById:null,
		...overrides,
	};
}

beforeEach(()=>{
	vi.clearAllMocks();
	currentFunding=makeRequest();
	mocks.requireAdmin.mockResolvedValue({id:'admin-1',role:'ADMIN'});
	mocks.requireFinancialReviewer.mockResolvedValue({id:'admin-1',role:'ADMIN'});
	mocks.assertActiveBankAdmin.mockResolvedValue(undefined);
	mocks.assertActiveBankReviewer.mockResolvedValue(undefined);
	tx={
		fundingRequest:{
			findUnique:vi.fn(async()=>({...currentFunding})),
			findUniqueOrThrow:vi.fn(async()=>({...currentFunding})),
			aggregate:vi.fn().mockResolvedValue({_sum:{amount:new Prisma.Decimal(0)}}),
			updateMany:vi.fn(async({where,data}:{where:Record<string,unknown>;data:Record<string,unknown>})=>{
				if(typeof where.approvalInitiatedById==='string'&&currentFunding.approvalInitiatedById!==where.approvalInitiatedById)return {count:0};
				if(where.approvalInitiatedById===null&&currentFunding.approvalInitiatedById!==null)return {count:0};
				currentFunding={...currentFunding,...data,updatedAt:new Date()};return {count:1};
			}),
		},
		$queryRaw:vi.fn(),
		auditLog:{create:vi.fn().mockResolvedValue({})},
		user:{findUnique:vi.fn().mockResolvedValue({role:'ADMIN',status:'ACTIVE'})},
	};
	mocks.requireAdmin.mockResolvedValue({id:'admin-1',role:'ADMIN'});
	mocks.requireFinancialReviewer.mockResolvedValue({id:'admin-1',role:'ADMIN'});
	mocks.transaction.mockImplementation(async(callback:(transaction:unknown)=>Promise<unknown>)=>{
		const before={...currentFunding};
		try{return await callback(tx)}catch(error){currentFunding=before;throw error}
	});
	mocks.userFindUnique.mockResolvedValue({email:'user@example.test'});
	mocks.ensureUserLedger.mockResolvedValue({id:'real-usd-ledger',currency:'USD'});
	mocks.ensureSystemAccount.mockResolvedValue({id:'real-clearing',currency:'USD'});
	mocks.postGrossCreditWithFee.mockResolvedValue(undefined);
	mocks.balance.mockResolvedValue(new Prisma.Decimal('100.00'));
	mocks.roundUsdAmount.mockImplementation((value:number|string)=>new Prisma.Decimal(value).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP));
	mocks.createNotification.mockResolvedValue(undefined);
	mocks.sendSupportEmail.mockResolvedValue({sent:false,reason:'not-configured'});
});

describe('single-administrator REAL funding route',()=>{
	it('reviews and credits a deposit atomically through the internal ledger',async()=>{
		const submittedBalance=new Prisma.Decimal(0);
		expect(submittedBalance.toFixed(2)).toBe('0.00');

		const response=await PATCH(reviewRequest('APPROVED'));
		const body=await response.json();
		expect(response.status).toBe(200);
		expect(currentFunding).toMatchObject({status:FundingStatus.APPROVED,creditedCurrency:'USD',creditedAmount:new Prisma.Decimal('38.25'),feeAmount:new Prisma.Decimal('4.25'),feePercent:new Prisma.Decimal('10')});
		expect(mocks.ensureUserLedger).toHaveBeenCalledWith(tx,'user-1',AccountMode.REAL,'USD');
		expect(mocks.postGrossCreditWithFee).toHaveBeenCalledTimes(1);
		expect(mocks.postGrossCreditWithFee).toHaveBeenCalledWith(tx,expect.objectContaining({
			reference:`FUNDING:${transactionId}:APPROVED`,
			grossAmount:new Prisma.Decimal('42.50'),
			creditedAmount:new Prisma.Decimal('38.25'),
			feeAmount:new Prisma.Decimal('4.25'),
		}));
		expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
			actorId:'admin-1',
			action:'FUNDING_APPROVED',
			metadata:expect.objectContaining({userId:'user-1',accountMode:AccountMode.REAL,status:FundingStatus.APPROVED,approvalInitiatedById:'admin-1',approvedById:'admin-1',ledgerTransactionReference:`FUNDING:${transactionId}:APPROVED`}),
		})}));
		expect(body).toMatchObject({creditedCurrency:'USD',accountMode:AccountMode.REAL});
		const repeatedApproval=await PATCH(reviewRequest('APPROVED'));
		expect(repeatedApproval.status).toBe(409);
		expect(mocks.postGrossCreditWithFee).toHaveBeenCalledOnce();
	});

	it('does not allow a financial reviewer account to approve funding',async()=>{
		mocks.requireAdmin.mockRejectedValue(new Error('FORBIDDEN'));
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(403);
		expect(currentFunding.approvalInitiatedById).toBeNull();
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('blocks deposit credit when payment evidence is missing',async()=>{
		currentFunding=makeRequest({receiptKey:null});
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(409);
		expect(currentFunding).toMatchObject({status:FundingStatus.PENDING_REVIEW,approvalInitiatedById:null});
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('allows the primary administrator to complete a legacy staged approval',async()=>{
		currentFunding=makeRequest({approvalInitiatedById:'reviewer-1'});
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(200);
		expect(currentFunding).toMatchObject({status:FundingStatus.APPROVED,approvalInitiatedById:'admin-1'});
		expect(mocks.postGrossCreditWithFee).toHaveBeenCalledOnce();
	});

	it('does not allow an administrator to approve their own customer funding request',async()=>{
		currentFunding=makeRequest({userId:'admin-1'});
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(403);
		expect(currentFunding.status).toBe(FundingStatus.PENDING_REVIEW);
		expect(currentFunding.approvalInitiatedById).toBeNull();
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('does not post a credit if another concurrent approval claims the request first',async()=>{
		tx.fundingRequest.updateMany.mockResolvedValueOnce({count:0});
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(409);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
		expect(currentFunding.status).toBe(FundingStatus.PENDING_REVIEW);
	});

	it('does not permit a client-supplied amount to alter the approved request credit',async()=>{
		const response=await PATCH(reviewRequest('APPROVED',{creditedAmount:1}));
		expect(response.status).toBe(200);
		expect(mocks.postGrossCreditWithFee).toHaveBeenCalledWith(tx,expect.objectContaining({grossAmount:new Prisma.Decimal('42.50'),creditedAmount:new Prisma.Decimal('38.25')}));
	});

	it('uses serializable transactions and returns a conflict when the database detects a concurrent review',async()=>{
		mocks.transaction.mockRejectedValue({code:'P2034'});
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({error:'The request changed during review. Refresh the funding queue and try again.'});
		expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function),expect.objectContaining({
			isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
		}));
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('does not credit on rejection and records the rejection',async()=>{
		const response=await PATCH(reviewRequest('REJECTED',{note:'Request does not meet policy'}));
		expect(response.status).toBe(200);
		expect(currentFunding.status).toBe(FundingStatus.REJECTED);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
		expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({action:'FUNDING_REJECTED'})}));
	});

	it('requires REAL withdrawals to use the separate internal ledger lifecycle',async()=>{
		currentFunding=makeRequest({type:FundingType.WITHDRAWAL,method:'Internal REAL withdrawal request',amount:new Prisma.Decimal('10.00'),transactionReference:null});
		const response=await PATCH(reviewRequest('APPROVED'));
		const body=await response.json();
		expect(response.status).toBe(409);
		expect(body.error).toContain('approval, processing, and internal ledger confirmation');
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('requires withdrawal rejection to use the audited lifecycle route',async()=>{
		currentFunding=makeRequest({type:FundingType.WITHDRAWAL,amount:new Prisma.Decimal('10.00'),transactionReference:null});
		const response=await PATCH(reviewRequest('REJECTED',{note:'No withdrawal evidence'}));
		expect(response.status).toBe(409);
		expect(currentFunding.status).toBe(FundingStatus.PENDING_REVIEW);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('does not approve legacy non-USD requests or post credits',async()=>{
		currentFunding=makeRequest({currency:'BTC',amount:new Prisma.Decimal('0.125')});
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(409);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
		expect(tx.fundingRequest.updateMany).not.toHaveBeenCalled();
	});

	it('does not approve legacy DEMO funding requests',async()=>{
		currentFunding=makeRequest({accountMode:AccountMode.DEMO});
		const response=await PATCH(reviewRequest('APPROVED'));
		expect(response.status).toBe(409);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
		expect(tx.fundingRequest.updateMany).not.toHaveBeenCalled();
	});
});
