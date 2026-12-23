import {CryptoDepositStatus,Prisma} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireAdmin:vi.fn(),requireFinancialReviewer:vi.fn(),transaction:vi.fn(),
	assertActiveBankAdmin:vi.fn(),assertActiveBankReviewer:vi.fn(),
	ensureSystemAccount:vi.fn(),ensureUserLedger:vi.fn(),postGrossCreditWithFee:vi.fn(),balance:vi.fn(),
	createNotification:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireAdmin:mocks.requireAdmin,requireFinancialReviewer:mocks.requireFinancialReviewer}));
vi.mock('@/lib/db',()=>({db:{$transaction:mocks.transaction}}));
vi.mock('@/lib/platform-bank',()=>({assertActiveBankAdmin:mocks.assertActiveBankAdmin,assertActiveBankReviewer:mocks.assertActiveBankReviewer}));
vi.mock('@/lib/ledger',()=>({
	ensureSystemAccount:mocks.ensureSystemAccount,ensureUserLedger:mocks.ensureUserLedger,
	postGrossCreditWithFee:mocks.postGrossCreditWithFee,balance:mocks.balance,
	roundUsdAmount:(value:string|number|Prisma.Decimal)=>new Prisma.Decimal(value).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP),
}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification}));
vi.mock('@/lib/crypto-deposit',()=>({isCryptoAutoCreditEnabled:()=>false}));

import {PATCH} from '@/app/api/admin/crypto/deposits/route';

const depositId='crypto-deposit-1';
let current:Record<string,unknown>;
const tx={
	cryptoDeposit:{
		findUnique:vi.fn(async()=>({...current})),
		updateMany:vi.fn(async()=>({count:1})),
		update:vi.fn(async({data}:{data:Record<string,unknown>})=>{current={...current,...data};return current}),
	},
	ledgerTransaction:{findUnique:vi.fn().mockResolvedValue({id:'ledger-transaction-1'})},
	fundingRequest:{create:vi.fn().mockResolvedValue({id:'funding-1'})},
	auditLog:{create:vi.fn().mockResolvedValue({})},
};

function request(body:Record<string,unknown>){
	return new Request('https://aurevia.test/api/admin/crypto/deposits',{
		method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(body),
	});
}

beforeEach(()=>{
	vi.clearAllMocks();
	current={
		id:depositId,userId:'user-1',status:CryptoDepositStatus.VERIFIED,asset:'BTC',network:'Bitcoin',
		transactionHash:'submitted-hash',submittedMemo:null,approvalInitiatedById:'admin-1',
		evidenceKey:'user-1/receipt.png',
		creditedUsdAmount:new Prisma.Decimal('9.00'),feeUsdAmount:new Prisma.Decimal('1.00'),
	};
	mocks.requireAdmin.mockResolvedValue({id:'admin-1',role:'ADMIN'});
	mocks.assertActiveBankAdmin.mockResolvedValue(undefined);
	mocks.transaction.mockImplementation(async(callback:(transaction:unknown)=>Promise<unknown>)=>callback(tx));
	mocks.ensureUserLedger.mockResolvedValue({id:'user-ledger',currency:'USD'});
	mocks.ensureSystemAccount.mockResolvedValue({id:'system-ledger',currency:'USD'});
	mocks.postGrossCreditWithFee.mockResolvedValue(undefined);
	mocks.balance.mockResolvedValue(new Prisma.Decimal('25.00'));
	mocks.createNotification.mockResolvedValue(undefined);
});

describe('single-administrator crypto deposit credit',()=>{
	it('posts the manually approved amount directly to the internal ledger',async()=>{
		const response=await PATCH(request({id:depositId,action:'APPROVE_CREDIT',note:'Verified against the approved internal credit'}));

		expect(response.status).toBe(200);
		expect(mocks.postGrossCreditWithFee).toHaveBeenCalledWith(tx,expect.objectContaining({
			grossAmount:new Prisma.Decimal('10.00'),
			creditedAmount:new Prisma.Decimal('9.00'),
			feeAmount:new Prisma.Decimal('1.00'),
		}));
		expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
			actorId:'admin-1',action:'CRYPTO_DEPOSIT_CREDITED',
		})}));
		expect(current).toMatchObject({status:CryptoDepositStatus.CREDITED,approvalInitiatedById:'admin-1',creditedById:'admin-1'});
	});

	it('does not credit a final crypto deposit twice',async()=>{
		current.status=CryptoDepositStatus.CREDITED;
		const response=await PATCH(request({id:depositId,action:'APPROVE_CREDIT',note:'Duplicate approval'}));
		expect(response.status).toBe(409);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('requires privately stored evidence before crediting a crypto deposit',async()=>{
		delete current.evidenceKey;
		const response=await PATCH(request({id:depositId,action:'APPROVE_CREDIT',note:'Review completed'}));
		expect(response.status).toBe(409);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('rejects concurrent duplicate approval while another transaction holds the review lock',async()=>{
		tx.cryptoDeposit.updateMany.mockResolvedValueOnce({count:0});
		const response=await PATCH(request({id:depositId,action:'APPROVE_CREDIT',note:'Concurrent approval'}));
		expect(response.status).toBe(409);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});

	it('rejects crypto credit requests from users without administrator access',async()=>{
		mocks.requireAdmin.mockRejectedValue(new Error('FORBIDDEN'));
		const response=await PATCH(request({id:depositId,action:'APPROVE_CREDIT',note:'Review completed'}));

		expect(response.status).toBe(403);
		expect(mocks.postGrossCreditWithFee).not.toHaveBeenCalled();
	});
});
