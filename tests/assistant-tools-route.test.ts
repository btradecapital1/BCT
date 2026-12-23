import {Prisma} from '@prisma/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	ledgerFindUnique:vi.fn(),
	fundingFindMany:vi.fn(),
	auditCreate:vi.fn(),
	balance:vi.fn(),
	reservedWithdrawalAmount:vi.fn(),
	rateLimit:vi.fn(),
	isAllowedMutationOrigin:vi.fn(()=>true),
}));

vi.mock('@/lib/auth',()=>({
	requireUser:mocks.requireUser,
	authFailureStatus:(error:unknown)=>error instanceof Error&&error.message==='UNAUTHORIZED'?401:error instanceof Error&&error.message==='FORBIDDEN'?403:null,
}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	ledgerAccount:{findUnique:mocks.ledgerFindUnique},
	fundingRequest:{findMany:mocks.fundingFindMany},
	auditLog:{create:mocks.auditCreate},
}}));
vi.mock('@/lib/ledger',()=>({balance:mocks.balance,reservedWithdrawalAmount:mocks.reservedWithdrawalAmount}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:mocks.isAllowedMutationOrigin}));
vi.mock('@/lib/rate-limit',()=>({RateLimitError:class extends Error{},rateLimit:mocks.rateLimit}));

import {POST} from '@/app/api/assistant/tools/route';

function request(body:Record<string,unknown>){
	return new Request('https://aurevia.test/api/assistant/tools',{
		method:'POST',
		headers:{'content-type':'application/json',origin:'https://aurevia.test'},
		body:JSON.stringify(body),
	});
}

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireUser.mockResolvedValue({id:'authenticated-user'});
	mocks.userFindUnique.mockResolvedValue({status:'ACTIVE',accountMode:'REAL',approvedTier:2,kycStatus:'APPROVED'});
	mocks.ledgerFindUnique.mockResolvedValue({id:'own-real-ledger',currency:'USD'});
	mocks.fundingFindMany.mockResolvedValue([{
		type:'WITHDRAWAL',status:'PENDING',amount:new Prisma.Decimal('25'),currency:'USD',createdAt:new Date('2026-12-18T10:00:00.000Z'),
	}]);
	mocks.balance.mockResolvedValue(new Prisma.Decimal('100'));
	mocks.reservedWithdrawalAmount.mockResolvedValue(new Prisma.Decimal('25'));
	mocks.auditCreate.mockResolvedValue({});
});

afterEach(()=>vi.restoreAllMocks());

describe('Aurevia AI read-only tool endpoint',()=>{
	it('uses the server-authenticated owner and returns only read-only account facts',async()=>{
		const response=await POST(request({name:'get_my_account_overview',arguments:{}}));
		const body=await response.json();

		expect(response.status).toBe(200);
		expect(mocks.userFindUnique).toHaveBeenCalledWith(expect.objectContaining({where:{id:'authenticated-user'}}));
		expect(mocks.ledgerFindUnique).toHaveBeenCalledWith({where:{code:'USER:authenticated-user:REAL:USD'},select:{id:true,currency:true}});
		expect(body).toMatchObject({
			accountMode:'REAL',
			verificationStatus:'APPROVED',
			wallet:{ledgerBalance:'100',availableBalance:'75',kind:'internal BtradeCapital ledger balance'},
			fundingRequests:[{type:'WITHDRAWAL',status:'PENDING',amount:'25',currency:'USD'}],
		});
		expect(JSON.stringify(body)).not.toContain('authenticated-user');
		expect(mocks.auditCreate).toHaveBeenCalledOnce();
	});

	it('rejects unauthenticated calls before reading account data',async()=>{
		mocks.requireUser.mockRejectedValueOnce(new Error('UNAUTHORIZED'));
		const response=await POST(request({name:'get_my_account_overview',arguments:{}}));

		expect(response.status).toBe(401);
		expect(mocks.userFindUnique).not.toHaveBeenCalled();
		expect(mocks.ledgerFindUnique).not.toHaveBeenCalled();
	});

	it('rejects unknown tools and caller-supplied user IDs',async()=>{
		const unknownTool=await POST(request({name:'submitWithdrawalRequest',arguments:{amount:50}}));
		const suppliedOwner=await POST(request({name:'get_my_account_overview',userId:'another-user'}));

		expect(unknownTool.status).toBe(400);
		expect(suppliedOwner.status).toBe(400);
		expect(mocks.ledgerFindUnique).not.toHaveBeenCalled();
	});
});
