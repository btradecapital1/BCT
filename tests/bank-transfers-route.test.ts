import {AccountMode,Prisma,UserStatus} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	transaction:vi.fn(),
	distributedRateLimit:vi.fn(),
	ensureBankAccount:vi.fn(),
	ensureBankLedger:vi.fn(),
	balance:vi.fn(),
	postDoubleEntry:vi.fn(),
	createNotification:vi.fn(),
	ledgerFindUnique:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser,authFailureStatus:()=>null}));
vi.mock('@/lib/db',()=>({db:{$transaction:mocks.transaction}}));
vi.mock('@/lib/distributed-rate-limit',()=>({distributedRateLimit:mocks.distributedRateLimit}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:()=>true}));
vi.mock('@/lib/platform-bank',()=>({
	ensureBankAccount:mocks.ensureBankAccount,
	ensureBankLedger:mocks.ensureBankLedger,
}));
vi.mock('@/lib/ledger',()=>({balance:mocks.balance,postDoubleEntry:mocks.postDoubleEntry}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification}));

import {GET,POST} from '@/app/api/bank/transfers/route';

const recipientAccountIdentifier='AVR-0123456789ABCDEF0123';
const idempotencyKey='123e4567-e89b-42d3-a456-426614174000';
const recipientRecord={
	id:'recipient-bank-account',userId:'recipient-1',accountIdentifier:recipientAccountIdentifier,status:'ACTIVE',
	user:{id:'recipient-1',name:'Recipient Name',role:'USER',status:UserStatus.ACTIVE,accountMode:AccountMode.REAL,accountRestricted:false},
};

function txMock(recipient:typeof recipientRecord|null=recipientRecord){
	return {
		user:{findUnique:vi.fn().mockResolvedValue({accountMode:AccountMode.REAL,status:UserStatus.ACTIVE,role:'USER',accountRestricted:false})},
		bankAccount:{findUnique:vi.fn().mockResolvedValue(recipient)},
		$queryRaw:vi.fn(),
		ledgerTransaction:{
			findUnique:mocks.ledgerFindUnique,
			findUniqueOrThrow:vi.fn().mockResolvedValue({id:'bank-transfer-transaction'}),
		},
		auditLog:{create:vi.fn().mockResolvedValue({})},
	};
}

describe('Aurevia Bank internal transfers',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'sender-1'});
		mocks.distributedRateLimit.mockResolvedValue(undefined);
		mocks.ensureBankAccount.mockResolvedValue({id:'sender-account',status:'ACTIVE'});
		mocks.ensureBankLedger.mockImplementation(async(_tx:unknown,userId:string)=>({id:`${userId}-ledger`}));
		mocks.postDoubleEntry.mockResolvedValue(undefined);
		mocks.createNotification.mockResolvedValue(undefined);
		mocks.ledgerFindUnique.mockResolvedValue(null);
	});

	it('verifies a recipient account without exposing private profile fields',async()=>{
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback(txMock()));

		const response=await GET(new Request(`https://aurevia.test/api/bank/transfers?accountIdentifier=${recipientAccountIdentifier}`));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({recipient:{accountIdentifier:recipientAccountIdentifier,recipientName:'Recipient Name'}});
	});

	it('posts one atomic debit and credit between the two bank ledgers',async()=>{
		const tx=txMock();
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback(tx));
		mocks.balance.mockImplementation(async(_tx:unknown,accountId:string)=>accountId==='sender-1-ledger'
			?(mocks.balance.mock.calls.length===1?new Prisma.Decimal('100.00'):new Prisma.Decimal('75.00'))
			:new Prisma.Decimal('0.00'));

		const response=await POST(new Request('https://aurevia.test/api/bank/transfers',{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({recipientAccountIdentifier,amount:'25.00',idempotencyKey}),
		}));
		const body=await response.json();

		expect(response.status).toBe(201);
		expect(body).toMatchObject({reference:`BANK:TRANSFER:sender-1:${idempotencyKey}`,senderBalance:'75',replayed:false});
		expect(mocks.postDoubleEntry).toHaveBeenCalledWith(tx,expect.objectContaining({
			debitAccountId:'sender-1-ledger',creditAccountId:'recipient-1-ledger',amount:new Prisma.Decimal('25.00'),
		}));
		expect(mocks.createNotification).toHaveBeenCalledTimes(2);
		expect(tx.auditLog.create).toHaveBeenCalledOnce();
	});

	it('rejects a transfer that would overdraw the sender bank ledger',async()=>{
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback(txMock()));
		mocks.balance.mockResolvedValue(new Prisma.Decimal('10.00'));

		const response=await POST(new Request('https://aurevia.test/api/bank/transfers',{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({recipientAccountIdentifier,amount:'25.00',idempotencyKey}),
		}));

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({error:'Insufficient available BtradeCapital Bank balance.'});
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('replays a duplicate request without posting or notifying twice',async()=>{
		mocks.ledgerFindUnique.mockResolvedValue({
			id:'bank-transfer-transaction',
			accountMode:AccountMode.REAL,
			entries:[
				{accountId:'sender-1-ledger',type:'DEBIT',amount:new Prisma.Decimal('25.00')},
				{accountId:'recipient-1-ledger',type:'CREDIT',amount:new Prisma.Decimal('25.00')},
			],
		});
		mocks.balance.mockResolvedValue(new Prisma.Decimal('75.00'));
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback(txMock()));

		const response=await POST(new Request('https://aurevia.test/api/bank/transfers',{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({recipientAccountIdentifier,amount:'25.00',idempotencyKey}),
		}));

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({replayed:true,senderBalance:'75'});
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
		expect(mocks.createNotification).not.toHaveBeenCalled();
	});

	it('rejects a recipient number that cannot identify an eligible account',async()=>{
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback(txMock(null)));

		const response=await GET(new Request(`https://aurevia.test/api/bank/transfers?accountIdentifier=${recipientAccountIdentifier}`));

		expect(response.status).toBe(404);
	});
});
