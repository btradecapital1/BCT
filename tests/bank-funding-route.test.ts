import {AccountMode,Prisma,UserStatus} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	transaction:vi.fn(),
	distributedRateLimit:vi.fn(),
	ensureBankAccount:vi.fn(),
	assertBankAccountActive:vi.fn(),
	ensureBankLedger:vi.fn(),
	ensureUserLedger:vi.fn(),
	balance:vi.fn(),
	postDoubleEntry:vi.fn(),
	getRealWithdrawableBalance:vi.fn(),
	createNotification:vi.fn(),
	ledgerFindUnique:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser,authFailureStatus:()=>null}));
vi.mock('@/lib/db',()=>({db:{$transaction:mocks.transaction}}));
vi.mock('@/lib/distributed-rate-limit',()=>({distributedRateLimit:mocks.distributedRateLimit}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:()=>true}));
vi.mock('@/lib/platform-bank',()=>({
	ensureBankAccount:mocks.ensureBankAccount,
	assertBankAccountActive:mocks.assertBankAccountActive,
	ensureBankLedger:mocks.ensureBankLedger,
}));
vi.mock('@/lib/ledger',()=>({
	balance:mocks.balance,ensureUserLedger:mocks.ensureUserLedger,postDoubleEntry:mocks.postDoubleEntry,
}));
vi.mock('@/lib/real-withdrawals',()=>({getRealWithdrawableBalance:mocks.getRealWithdrawableBalance}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification}));

import {POST} from '@/app/api/bank/funding/route';

function request(amount='30.00'){
	return new Request('https://aurevia.test/api/bank/funding',{
		method:'POST',
		headers:{'content-type':'application/json'},
		body:JSON.stringify({amount,idempotencyKey:'123e4567-e89b-42d3-a456-426614174000'}),
	});
}

describe('wallet-to-bank funding',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.distributedRateLimit.mockResolvedValue(undefined);
		mocks.ensureBankAccount.mockResolvedValue({id:'bank-account',status:'ACTIVE'});
		mocks.assertBankAccountActive.mockResolvedValue(undefined);
		mocks.ensureBankLedger.mockResolvedValue({id:'bank-ledger'});
		mocks.ensureUserLedger.mockResolvedValue({id:'wallet-ledger'});
		mocks.getRealWithdrawableBalance.mockResolvedValue(new Prisma.Decimal('100.00'));
		mocks.postDoubleEntry.mockResolvedValue(undefined);
		mocks.createNotification.mockResolvedValue(undefined);
		mocks.ledgerFindUnique.mockResolvedValue(null);
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({
			user:{findUnique:vi.fn().mockResolvedValue({accountMode:AccountMode.REAL,status:UserStatus.ACTIVE,role:'USER',accountRestricted:false})},
			$queryRaw:vi.fn(),
			ledgerTransaction:{
				findUnique:mocks.ledgerFindUnique,
				findUniqueOrThrow:vi.fn().mockResolvedValue({id:'ledger-transaction'}),
			},
			auditLog:{create:vi.fn().mockResolvedValue({})},
		}));
	});

	it('posts one balanced wallet debit and bank credit and returns distinct balances',async()=>{
		mocks.balance.mockImplementation(async(_tx:unknown,accountId:string)=>accountId==='wallet-ledger'
			?(mocks.balance.mock.calls.filter(call=>call[1]==='wallet-ledger').length===1?new Prisma.Decimal('100.00'):new Prisma.Decimal('70.00'))
			:new Prisma.Decimal('30.00'));

		const response=await POST(request());
		const body=await response.json();

		expect(response.status).toBe(201);
		expect(body).toMatchObject({reference:'BANK:FUND:user-1:123e4567-e89b-42d3-a456-426614174000',walletBalance:'70',bankBalance:'30',replayed:false});
		expect(mocks.postDoubleEntry).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({
			debitAccountId:'wallet-ledger',creditAccountId:'bank-ledger',amount:new Prisma.Decimal('30.00'),
		}));
		expect(mocks.createNotification).toHaveBeenCalledOnce();
	});

	it('rejects attempts to use wallet funds already reserved elsewhere',async()=>{
		mocks.balance.mockResolvedValue(new Prisma.Decimal('50.00'));
		mocks.getRealWithdrawableBalance.mockResolvedValue(new Prisma.Decimal('20.00'));

		const response=await POST(request('25.00'));

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({error:'Insufficient available BtradeCapital Wallet balance.'});
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('replays the same request without posting a second ledger transaction',async()=>{
		mocks.ledgerFindUnique.mockResolvedValue({
			id:'ledger-transaction',
			accountMode:AccountMode.REAL,
			entries:[
				{accountId:'wallet-ledger',type:'DEBIT',amount:new Prisma.Decimal('30.00')},
				{accountId:'bank-ledger',type:'CREDIT',amount:new Prisma.Decimal('30.00')},
			],
		});
		mocks.balance.mockImplementation(async(_tx:unknown,accountId:string)=>accountId==='wallet-ledger'
			?new Prisma.Decimal('70.00'):new Prisma.Decimal('30.00'));

		const response=await POST(request());
		const body=await response.json();

		expect(response.status).toBe(200);
		expect(body).toMatchObject({replayed:true,walletBalance:'70',bankBalance:'30'});
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
		expect(mocks.createNotification).not.toHaveBeenCalled();
	});

	it('rejects a bank funding request in DEMO mode',async()=>{
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({
			user:{findUnique:vi.fn().mockResolvedValue({accountMode:AccountMode.DEMO,status:UserStatus.ACTIVE,role:'USER',accountRestricted:false})},
		}));

		const response=await POST(request());

		expect(response.status).toBe(403);
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});
});
