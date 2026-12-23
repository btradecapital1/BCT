import {AccountMode,WalletOperationStatus,WalletOperationType} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireAdmin:vi.fn(),
	userFindMany:vi.fn(),
	userFindUnique:vi.fn(),
	accountFindMany:vi.fn(),
	operationFindMany:vi.fn(),
	auditFindMany:vi.fn(),
	transactionBalance:vi.fn(),
	reservations:vi.fn(),
	available:vi.fn(),
	createDeposit:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({authFailureStatus:(error:unknown)=>error instanceof Error&&error.message==='UNAUTHORIZED'?401:error instanceof Error&&error.message==='FORBIDDEN'?403:null,requireAdmin:mocks.requireAdmin}));
vi.mock('@/lib/db',()=>({db:{
	user:{findMany:mocks.userFindMany,findUnique:mocks.userFindUnique},
	ledgerAccount:{findMany:mocks.accountFindMany},
	walletOperation:{findMany:mocks.operationFindMany},
	auditLog:{findMany:mocks.auditFindMany,create:vi.fn()},
}}));
vi.mock('@/lib/ledger',()=>({balance:mocks.transactionBalance}));
vi.mock('@/lib/real-wallet-reservations',()=>({getWalletReservations:mocks.reservations,availableWalletAmount:mocks.available}));
vi.mock('@/lib/admin-direct-deposits',()=>({
	AdminDirectDepositError:class AdminDirectDepositError extends Error{constructor(readonly code:string){super(code)}},
	createAdminDirectDeposit:mocks.createDeposit,
}));

import {GET,POST} from '@/app/api/admin/direct-deposits/route';

const eligibleUser={
	id:'user-1',aureviaExchangeId:'AVR-111',email:'member@example.test',name:'Member Name',
	firstName:'Member',middleName:null,lastName:'Name',accountMode:AccountMode.REAL,
};
const operation={
	id:'operation-1',userId:'user-1',type:WalletOperationType.ADMIN_DIRECT_DEPOSIT,
	status:WalletOperationStatus.COMPLETED,amount:'15.00',currency:'USD',
	reference:'ADMIN_DIRECT_DEPOSIT:transaction-ref',createdAt:new Date('2026-12-20T08:00:00Z'),
	user:{...eligibleUser},
};

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireAdmin.mockResolvedValue({id:'admin-1'});
	mocks.userFindMany.mockResolvedValue([eligibleUser]);
	mocks.userFindUnique.mockResolvedValue(eligibleUser);
	mocks.accountFindMany.mockResolvedValue([]);
	mocks.operationFindMany.mockResolvedValue([operation]);
	mocks.auditFindMany.mockImplementation(async({where}:{where:{action:string}})=>where.action==='ADMIN_DIRECT_DEPOSIT_FAILED'?[]:[{
		entityId:'operation-1',
		actor:{id:'admin-1',name:'Primary Admin',email:'admin@example.test'},
		metadata:{previousBalance:'5.00',newBalance:'20.00',reason:'Goodwill credit',internalReference:'CASE-9'},
	}]);
	mocks.transactionBalance.mockResolvedValue({toString:()=> '0.00'});
	mocks.reservations.mockResolvedValue({buy:0,sell:0,withdrawals:0,unboundedBuyReservation:false});
	mocks.available.mockImplementation((current:unknown)=>current);
	mocks.createDeposit.mockResolvedValue({replayed:false,operation:{id:'operation-1',reference:operation.reference,createdAt:operation.createdAt,amount:'15.00',currency:'USD',accountMode:AccountMode.REAL},user:{id:'user-1',name:'Member Name',email:'member@example.test'},previousBalance:'5',newBalance:'20',previousAvailableBalance:'5',newAvailableBalance:'20'});
});

describe('admin direct deposit API',()=>{
	it('searches and returns only safe identity and wallet summary fields',async()=>{
		const response=await GET(new Request('https://aurevia.test/api/admin/direct-deposits?search=Member%20Name'));
		const body=await response.json();
		expect(response.status).toBe(200);
		expect(body.users[0]).toMatchObject({
			id:'user-1',
			accountIdentifier:'AVR-111',
			name:'Member Name',
			email:'member@example.test',
			accountMode:AccountMode.REAL,
			wallets:[{currency:'USD'}],
		});
		expect(body.users[0]).not.toHaveProperty('phone');
		expect(mocks.userFindMany).toHaveBeenCalledWith(expect.objectContaining({
			where:expect.objectContaining({role:'USER',status:'ACTIVE',depositEnabled:true,accountRestricted:false}),
		}));
	});

	it('returns successful administrator history with balance snapshots and actor',async()=>{
		const response=await GET(new Request('https://aurevia.test/api/admin/direct-deposits?history=true&currency=USD'));
		const body=await response.json();
		expect(response.status).toBe(200);
		expect(body.transactions[0]).toMatchObject({
			reference:operation.reference,
			user:{id:'user-1',email:'member@example.test',accountIdentifier:'AVR-111'},
			previousBalance:'5.00',
			newBalance:'20.00',
			admin:{id:'admin-1',email:'admin@example.test'},
			reason:'Goodwill credit',
			internalReference:'CASE-9',
			status:WalletOperationStatus.COMPLETED,
		});
		expect(mocks.operationFindMany).toHaveBeenCalledWith(expect.objectContaining({
			where:expect.objectContaining({type:WalletOperationType.ADMIN_DIRECT_DEPOSIT,currency:'USD'}),
		}));
	});

	it('does not expose search or history to an unauthorized account',async()=>{
		mocks.requireAdmin.mockRejectedValue(new Error('FORBIDDEN'));
		const response=await GET(new Request('https://aurevia.test/api/admin/direct-deposits?search=member'));
		expect(response.status).toBe(403);
		expect(mocks.userFindMany).not.toHaveBeenCalled();
	});

	it('submits the server-validated transaction through the direct-credit service',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/admin/direct-deposits',{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({userId:'user-1',amount:'15.00',currency:'USD',idempotencyKey:'123e4567-e89b-42d3-a456-426614174000'}),
		}));
		expect(response.status).toBe(201);
		expect(mocks.createDeposit).toHaveBeenCalledWith(expect.objectContaining({
			adminId:'admin-1',userId:'user-1',amount:'15.00',currency:'USD',
		}));
		expect(await response.json()).toMatchObject({operation:{reference:operation.reference,amount:'15.00'}});
	});
});
