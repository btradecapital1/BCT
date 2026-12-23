import {AccountMode,FundingStatus,FundingType} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	readInstructions:vi.fn(),
	transaction:vi.fn(),
	fundingCreate:vi.fn(),
	fundingFindUnique:vi.fn(),
	fundingFindFirst:vi.fn(),
	userFindUnique:vi.fn(),
	auditCreate:vi.fn(),
	createNotification:vi.fn(),
	notifyAdmins:vi.fn(),
	upload:vi.fn(),
	deleteObject:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({authFailureStatus:()=>null,requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{$transaction:mocks.transaction,systemSetting:{findUnique:vi.fn()}}}));
vi.mock('@/lib/bank-deposit-instructions',()=>({
	readBankDepositInstructions:mocks.readInstructions,
}));
vi.mock('@/lib/private-storage',async importOriginal=>{
	const actual=await importOriginal<typeof import('@/lib/private-storage')>();
	return {
		...actual,
	createPrivateObjectKey:()=> 'private/receipt/evidence.png',
	deletePrivateObject:mocks.deleteObject,
	uploadPrivateObject:mocks.upload,
	};
});
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification,notifyActiveAdmins:mocks.notifyAdmins}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:()=>true}));
vi.mock('@/lib/distributed-rate-limit',()=>({distributedRateLimit:vi.fn()}));
vi.mock('@/lib/withdrawal-beneficiary',()=>({
	decryptWithdrawalBeneficiary:()=>({
		fullName:'Avery Example',bankName:'Source Bank',accountNumber:'1234567890',
		countryCode:'US',currency:'USD',accountType:'PERSONAL',
	}),
}));

import {POST} from '@/app/api/wallet/deposits/route';

const instructions={id:'123e4567-e89b-42d3-a456-426614174000',enabled:true,bankName:'Configured Bank',accountName:'Aurevia Ltd',accountNumber:'1234567890',paymentEmail:'payments@example.test',currency:'USD',instructions:'Use your unique reference.'};
const idempotencyKey='123e4567-e89b-42d3-a456-426614174001';
const png=Buffer.from([137,80,78,71,13,10,26,10,0]);

function request(options:{evidence?:boolean;destinationId?:string}={}){
	const form=new FormData();
	form.set('instructionsId',options.destinationId||instructions.id);
	form.set('beneficiaryId','bank-beneficiary-1');
	form.set('depositorName','Avery Example');
	form.set('amount','125.50');
	if(options.evidence!==false)form.set('evidence',new File([png],'proof.png',{type:'image/png'}));
	return new Request('https://aurevia.test/api/wallet/deposits',{
		method:'POST',
		headers:{origin:'https://aurevia.test','Idempotency-Key':idempotencyKey},
		body:form,
	});
}

describe('bank deposit submission',()=>{
	let funding:Record<string,unknown>;
	type ModelMock=Record<string,ReturnType<typeof vi.fn>>;
	let tx:{user:ModelMock;systemSetting:ModelMock;fundingRequest:ModelMock;withdrawalDestination:ModelMock;auditLog:ModelMock;$queryRaw:ReturnType<typeof vi.fn>};
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.readInstructions.mockResolvedValue(instructions);
		mocks.upload.mockResolvedValue(undefined);
		mocks.deleteObject.mockResolvedValue(undefined);
		mocks.createNotification.mockResolvedValue(undefined);
		mocks.notifyAdmins.mockResolvedValue(undefined);
		mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE',depositEnabled:true});
		funding={id:'funding-1',userId:'user-1',type:FundingType.DEPOSIT,amount:'125.50',currency:'USD',status:FundingStatus.PENDING_REVIEW,senderInfo:'Avery Example',receiptKey:'private/receipt/evidence.png'};
		mocks.fundingFindUnique.mockResolvedValue(null);
		mocks.fundingFindFirst.mockResolvedValue(null);
		mocks.fundingCreate.mockImplementation(async({data}:{data:Record<string,unknown>})=>({...funding,...data}));
		tx={
			user:{findUnique:mocks.userFindUnique},
			systemSetting:{findUnique:vi.fn()},
			fundingRequest:{findUnique:mocks.fundingFindUnique,findFirst:mocks.fundingFindFirst,create:mocks.fundingCreate},
			withdrawalDestination:{findFirst:vi.fn().mockResolvedValue({id:'bank-beneficiary-1',nickname:'Source account',ciphertext:'cipher',iv:'iv',authTag:'tag'})},
			auditLog:{create:mocks.auditCreate},
			$queryRaw:vi.fn(),
		};
		mocks.transaction.mockImplementation(async(callback:(transaction:unknown)=>Promise<unknown>)=>callback(tx));
	});

	it('stores private evidence and creates a pending review request without crediting a wallet',async()=>{
		const response=await POST(request());
		const body=await response.json();

		expect(response.status).toBe(201);
		expect(body).toMatchObject({id:'funding-1',status:FundingStatus.PENDING_REVIEW,hasReceipt:true,reference:'funding-1'});
		expect(mocks.upload).toHaveBeenCalledOnce();
		expect(mocks.fundingCreate).toHaveBeenCalledWith({data:expect.objectContaining({
			userId:'user-1',type:FundingType.DEPOSIT,method:'Bank Deposit',amount:expect.anything(),
			currency:'USD',status:FundingStatus.PENDING_REVIEW,senderInfo:'Avery Example',receiptKey:'private/receipt/evidence.png',
		})});
		expect(mocks.createNotification).toHaveBeenCalledOnce();
		expect(mocks.notifyAdmins).toHaveBeenCalledOnce();
		expect(body).not.toHaveProperty('receiptKey');
	});

	it('requires payment evidence before creating a request',async()=>{
		const response=await POST(request({evidence:false}));
		expect(response.status).toBe(400);
		expect(mocks.upload).not.toHaveBeenCalled();
		expect(mocks.fundingCreate).not.toHaveBeenCalled();
	});

	it('rejects a stale bank destination before uploading evidence',async()=>{
		mocks.readInstructions.mockResolvedValue({...instructions,id:'123e4567-e89b-42d3-a456-426614174099'});
		const response=await POST(request());
		expect(response.status).toBe(409);
		expect(mocks.upload).not.toHaveBeenCalled();
		expect(mocks.fundingCreate).not.toHaveBeenCalled();
	});
});
