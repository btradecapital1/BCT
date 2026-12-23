import {AccountMode,Prisma,UserStatus} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	transaction:vi.fn(),
	ensureBankAccount:vi.fn(),
	ensureBankLedger:vi.fn(),
	ensureUserLedger:vi.fn(),
	balance:vi.fn(),
	getRealWithdrawableBalance:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser,authFailureStatus:()=>null}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:mocks.userFindUnique},$transaction:mocks.transaction}}));
vi.mock('@/lib/platform-bank',()=>({
	ensureBankAccount:mocks.ensureBankAccount,
	ensureBankLedger:mocks.ensureBankLedger,
}));
vi.mock('@/lib/ledger',()=>({balance:mocks.balance,ensureUserLedger:mocks.ensureUserLedger}));
vi.mock('@/lib/real-withdrawals',()=>({getRealWithdrawableBalance:mocks.getRealWithdrawableBalance}));

import {GET} from '@/app/api/bank/route';

describe('Aurevia Bank summary',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:UserStatus.ACTIVE,role:'USER',accountRestricted:false});
		mocks.ensureBankAccount.mockResolvedValue({id:'bank-account',accountIdentifier:'AVR-0123456789ABCDEF0123',status:'ACTIVE',statusReason:null});
		mocks.ensureBankLedger.mockResolvedValue({id:'bank-ledger'});
		mocks.ensureUserLedger.mockResolvedValue({id:'wallet-ledger'});
		mocks.balance.mockImplementation(async(_tx:unknown,accountId:string)=>accountId==='bank-ledger'
			?new Prisma.Decimal('0.00'):new Prisma.Decimal('42.50'));
		mocks.getRealWithdrawableBalance.mockResolvedValue(new Prisma.Decimal('35.00'));
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({
			simulatedCard:{findMany:vi.fn().mockResolvedValue([])},
			ledgerEntry:{groupBy:vi.fn().mockResolvedValue([])},
		}));
	});

	it('returns a zero bank balance separately from the available wallet balance',async()=>{
		const response=await GET();
		const body=await response.json();

		expect(response.status).toBe(200);
		expect(body).toMatchObject({
			ledgerBalance:'0',
			available:'0',
			reserved:'0',
			walletBalance:'42.5',
			walletAvailable:'35',
		});
		expect(mocks.ensureBankLedger).toHaveBeenCalledWith(expect.anything(),'user-1','USD');
		expect(mocks.ensureUserLedger).toHaveBeenCalledWith(expect.anything(),'user-1',AccountMode.REAL,'USD');
	});
});
