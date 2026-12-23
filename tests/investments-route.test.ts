import {beforeEach,describe,expect,it,vi} from 'vitest';
import {Prisma} from '@prisma/client';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	opportunityFindMany:vi.fn(),
	opportunityFindUnique:vi.fn(),
	requestFindMany:vi.fn(),
	requestFindUnique:vi.fn(),
	requestCreate:vi.fn(),
	accountFindUnique:vi.fn(),
	transaction:vi.fn(),
	balance:vi.fn(),
	ensureSystemAccount:vi.fn(),
	ensureUserLedger:vi.fn(),
	initializeDemoAccount:vi.fn(),
	postDoubleEntry:vi.fn(),
	getRealWalletReservations:vi.fn(),
	lockRealWalletCurrencies:vi.fn(),
	lockWalletCurrencies:vi.fn(),
	createNotification:vi.fn(),
	notifyActiveAdmins:vi.fn(),
	configuredTierBoost:vi.fn(),
	getAccountTier:vi.fn(),
	getTierProfileRequirements:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	investmentOpportunity:{findMany:mocks.opportunityFindMany},
	investmentRequest:{findMany:mocks.requestFindMany},
	ledgerAccount:{findUnique:mocks.accountFindUnique},
	$transaction:mocks.transaction,
}}));
vi.mock('@/lib/ledger',()=>({
	balance:mocks.balance,
	ensureSystemAccount:mocks.ensureSystemAccount,
	ensureUserLedger:mocks.ensureUserLedger,
	initializeDemoAccount:mocks.initializeDemoAccount,
	postDoubleEntry:mocks.postDoubleEntry,
	roundUsdAmount:(value:Prisma.Decimal|string|number)=>new Prisma.Decimal(value).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP),
}));
vi.mock('@/lib/real-wallet-reservations',async importOriginal=>{
 const original=await importOriginal<typeof import('@/lib/real-wallet-reservations')>();
 return {...original,getRealWalletReservations:mocks.getRealWalletReservations,lockRealWalletCurrencies:mocks.lockRealWalletCurrencies,lockWalletCurrencies:mocks.lockWalletCurrencies};
});
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification,notifyActiveAdmins:mocks.notifyActiveAdmins}));
vi.mock('@/lib/tier-boosts',()=>({configuredTierBoost:mocks.configuredTierBoost}));
vi.mock('@/lib/production-policy',()=>({
	getAccountTier:mocks.getAccountTier,
	getTierProfileRequirements:mocks.getTierProfileRequirements,
}));

import {GET,POST} from '@/app/api/investments/route';

const opportunity={
	id:'real-opportunity',
	title:'Internal portfolio',
	category:'Equities',
	description:'A REAL-only internal investment opportunity for route tests.',
	assetSymbol:'AAPL',
	minimumAmount:new Prisma.Decimal(10),
	maximumAmount:new Prisma.Decimal(1000),
	targetReturnPercent:new Prisma.Decimal(8),
	durationDays:30,
	startsAt:null,
	maturesAt:null,
	riskLevel:'MODERATE',
	status:'AVAILABLE',
	targeted:false,
	demoEligible:true,
	realEligible:true,
	requiresApproval:true,
	targetPrice:null,
	stopPrice:null,
};
const profile={
	status:'ACTIVE',role:'USER',accountMode:'REAL',accountRestricted:false,approvedTier:1,name:'Practice user',
	country:'US',phone:null,phoneVerified:false,kycStatus:'NOT_SUBMITTED',kyc:null,kycDocuments:[],
};
const tx={
	user:{findUnique:mocks.userFindUnique},
	investmentOpportunity:{findUnique:mocks.opportunityFindUnique},
	investmentRequest:{findUnique:mocks.requestFindUnique,create:mocks.requestCreate},
	ledgerAccount:{upsert:vi.fn()},
	auditLog:{create:vi.fn()},
};

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireUser.mockResolvedValue({id:'real-user',accountMode:'REAL'});
	mocks.userFindUnique.mockResolvedValue(profile);
	mocks.opportunityFindMany.mockResolvedValue([opportunity]);
	mocks.opportunityFindUnique.mockResolvedValue(opportunity);
	mocks.requestFindMany.mockResolvedValue([]);
	mocks.requestFindUnique.mockResolvedValue(null);
	mocks.accountFindUnique.mockResolvedValue({id:'demo-ledger',startingBalance:new Prisma.Decimal(5000)});
	mocks.transaction.mockImplementation(async(callback:(transaction:typeof tx)=>unknown)=>callback(tx));
	mocks.balance.mockResolvedValue(new Prisma.Decimal(5000));
	mocks.ensureSystemAccount.mockResolvedValue({id:'demo-escrow'});
	mocks.ensureUserLedger.mockResolvedValue({id:'demo-ledger'});
	mocks.initializeDemoAccount.mockResolvedValue(undefined);
	mocks.postDoubleEntry.mockResolvedValue(undefined);
	mocks.getRealWalletReservations.mockResolvedValue({buy:new Prisma.Decimal(0),sell:new Prisma.Decimal(0),withdrawals:new Prisma.Decimal(0),unboundedBuyReservation:false});
	mocks.lockRealWalletCurrencies.mockResolvedValue(undefined);
	mocks.lockWalletCurrencies.mockResolvedValue(undefined);
	mocks.createNotification.mockResolvedValue(undefined);
	mocks.notifyActiveAdmins.mockResolvedValue(undefined);
	mocks.configuredTierBoost.mockResolvedValue(new Prisma.Decimal(0));
	mocks.getAccountTier.mockReturnValue({label:'Tier 1'});
	mocks.getTierProfileRequirements.mockReturnValue({profileComplete:true});
	mocks.requestCreate.mockImplementation(({data}:{data:Record<string,unknown>})=>Promise.resolve({
		id:`investment-${mocks.requestCreate.mock.calls.length}`,
		...data,
		requestedAt:new Date(),
		activatedAt:null,
		maturesAt:null,
		settlementReference:null,
		simulatedPayout:null,
		durationDays:30,
	}));
});

describe('REAL-only investment allocations',()=>{
	it('denies DEMO opportunity listing using the current database account mode',async()=>{
		mocks.requireUser.mockResolvedValue({id:'demo-user',accountMode:'DEMO'});
		mocks.userFindUnique.mockResolvedValue({...profile,accountMode:'DEMO'});
		const response=await GET();
		expect(response.status).toBe(200);
		expect(mocks.opportunityFindMany).toHaveBeenCalled();
		expect(mocks.requestFindMany).toHaveBeenCalled();
	});

	it('rejects a stale session whose mode does not match the database account mode',async()=>{
		mocks.requireUser.mockResolvedValue({id:'real-user',accountMode:'DEMO'});
		const response=await GET();
		expect(response.status).toBe(409);
		expect(mocks.opportunityFindMany).not.toHaveBeenCalled();
	});

	it('denies DEMO submissions before opening a ledger transaction',async()=>{
		mocks.requireUser.mockResolvedValue({id:'demo-user',accountMode:'DEMO'});
		mocks.userFindUnique.mockResolvedValue({...profile,accountMode:'DEMO'});
		const response=await POST(new Request('https://aurevia.test/api/investments',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},
			body:JSON.stringify({opportunityId:opportunity.id,amount:250}),
		}));
		expect(response.status).toBe(201);
		expect(mocks.transaction).toHaveBeenCalled();
		expect(mocks.postDoubleEntry).toHaveBeenCalled();
	});

	it('lists REAL-eligible opportunities and the REAL ledger balance',async()=>{
		const response=await GET();
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result).toMatchObject({accountMode:'REAL',availableBalance:'5000',startingBalance:'5000'});
		expect(result.opportunities).toHaveLength(1);
		expect(mocks.opportunityFindMany).toHaveBeenCalledWith(expect.objectContaining({where:{
			status:'AVAILABLE',realEligible:true,
			AND:[
				{OR:[{targeted:false},{recipients:{some:{userId:'real-user'}}}]},
				{OR:[{maturesAt:null},{maturesAt:{gt:expect.any(Date)}}]},
			],
		}}));
		expect(mocks.accountFindUnique).toHaveBeenCalledWith({where:{code:'USER:real-user:REAL:USD'},select:{id:true,startingBalance:true}});
	});

	it('excludes pending order and withdrawal reservations from the displayed investment balance',async()=>{
		mocks.balance.mockResolvedValue(new Prisma.Decimal(500));
		mocks.getRealWalletReservations.mockResolvedValue({buy:new Prisma.Decimal(200),sell:new Prisma.Decimal(0),withdrawals:new Prisma.Decimal(200),unboundedBuyReservation:false});

		const response=await GET();

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({availableBalance:'100'});
		expect(mocks.getRealWalletReservations).toHaveBeenCalledWith(expect.anything(),'real-user','USD');
	});

	it('rejects allocations exceeding the balance after paper-order collateral reservations',async()=>{
		mocks.balance.mockResolvedValue(new Prisma.Decimal(500));
		mocks.getRealWalletReservations.mockResolvedValue({buy:new Prisma.Decimal(200),sell:new Prisma.Decimal(0),withdrawals:new Prisma.Decimal(200),unboundedBuyReservation:false});

		const response=await POST(new Request('https://aurevia.test/api/investments',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},
			body:JSON.stringify({opportunityId:opportunity.id,amount:200}),
		}));

		expect(response.status).toBe(503);
		expect((await response.json()).error).toContain('REAL investment execution is unavailable');
		expect(mocks.getRealWalletReservations).not.toHaveBeenCalled();
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('allows repeat allocations and reserves funds only from the REAL ledger',async()=>{
		const submit=()=>POST(new Request('https://aurevia.test/api/investments',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},
			body:JSON.stringify({opportunityId:opportunity.id,amount:250}),
		}));
		const first=await submit();
		const second=await submit();

		expect(first.status).toBe(503);
		expect(second.status).toBe(503);
		expect(mocks.requestCreate).not.toHaveBeenCalled();
		expect(mocks.ensureUserLedger).not.toHaveBeenCalled();
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('blocks accepting a targeted opportunity that was not sent to the user',async()=>{
		mocks.requireUser.mockResolvedValue({id:'demo-user',accountMode:'DEMO'});
		mocks.userFindUnique.mockResolvedValue({...profile,accountMode:'DEMO'});
		mocks.opportunityFindUnique.mockResolvedValue({...opportunity,targeted:true,recipients:[{userId:'another-user'}]});
		const response=await POST(new Request('https://aurevia.test/api/investments',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},
			body:JSON.stringify({opportunityId:opportunity.id,amount:250}),
		}));

		expect(response.status).toBe(409);
		expect((await response.json()).error).toContain('investment not sent to user');
		expect(mocks.requestCreate).not.toHaveBeenCalled();
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('keeps a targeted opportunity private when its recipients have been deleted',async()=>{
		mocks.requireUser.mockResolvedValue({id:'demo-user',accountMode:'DEMO'});
		mocks.userFindUnique.mockResolvedValue({...profile,accountMode:'DEMO'});
		mocks.opportunityFindUnique.mockResolvedValue({...opportunity,targeted:true,recipients:[]});
		const response=await POST(new Request('https://aurevia.test/api/investments',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},
			body:JSON.stringify({opportunityId:opportunity.id,amount:250}),
		}));

		expect(response.status).toBe(409);
		expect((await response.json()).error).toContain('investment not sent to user');
		expect(mocks.requestCreate).not.toHaveBeenCalled();
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('rejects allocations that exceed the available REAL balance',async()=>{
		mocks.balance.mockResolvedValue(new Prisma.Decimal(100));

		const response=await POST(new Request('https://aurevia.test/api/investments',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},
			body:JSON.stringify({opportunityId:opportunity.id,amount:250}),
		}));

		expect(response.status).toBe(503);
		expect((await response.json()).error).toContain('REAL investment execution is unavailable');
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});
});
