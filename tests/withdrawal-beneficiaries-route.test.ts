import {AccountMode,WithdrawalDestinationType} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {encryptWithdrawalBeneficiary} from '@/lib/withdrawal-beneficiary';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	destinationFindMany:vi.fn(),
	destinationCreate:vi.fn(),
	destinationDeleteMany:vi.fn(),
	auditCreate:vi.fn(),
	transaction:vi.fn(),
	isAllowedMutationOrigin:vi.fn(),
	rateLimit:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({authFailureStatus:()=>0,requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	withdrawalDestination:{findMany:mocks.destinationFindMany},
	$transaction:mocks.transaction,
}}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:mocks.isAllowedMutationOrigin}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:mocks.rateLimit}));

import {GET,POST} from '@/app/api/wallet/withdrawal-beneficiaries/route';

let saved:{id:string;nickname:string;countryCode:string;maskedLabel:string;updatedAt:Date;ciphertext:string;iv:string;authTag:string};

function request(body:unknown,origin='https://aurevia.test'){
	return new Request('https://aurevia.test/api/wallet/withdrawal-beneficiaries',{
		method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body),
	});
}

beforeEach(()=>{
	vi.clearAllMocks();
	process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY=Buffer.alloc(32,5).toString('base64');
	saved={id:'destination-1',nickname:'Aurevia Customer',countryCode:'US',maskedLabel:'Example Bank · ••••7890',updatedAt:new Date(),...encryptWithdrawalBeneficiary({fullName:'Aurevia Customer',bankName:'Example Bank',accountNumber:'1234567890',countryCode:'US',currency:'USD',accountType:'PERSONAL',preferred:false})};
	mocks.requireUser.mockResolvedValue({id:'owner-1'});
	mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE'});
	mocks.destinationFindMany.mockResolvedValue([saved]);
	mocks.destinationCreate.mockResolvedValue(saved);
	mocks.destinationDeleteMany.mockResolvedValue({count:0});
	mocks.auditCreate.mockResolvedValue({});
	mocks.isAllowedMutationOrigin.mockReturnValue(true);
	mocks.rateLimit.mockReturnValue(undefined);
	mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({
		user:{findUnique:mocks.userFindUnique},
		withdrawalDestination:{create:mocks.destinationCreate},
		auditLog:{create:mocks.auditCreate},
	}));
});

describe('saved withdrawal beneficiary endpoints',()=>{
	it('lists only safe metadata for the authenticated owner',async()=>{
		const response=await GET();
		expect(response.status).toBe(200);
		const body=await response.json();
		expect(body).toMatchObject({beneficiaries:[{id:'destination-1',maskedLabel:'Example Bank · ••••7890'}]});
		expect(JSON.stringify(body)).not.toContain('ciphertext');
		expect(mocks.destinationFindMany).toHaveBeenCalledWith(expect.objectContaining({where:{userId:'owner-1',accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER}}));
	});

	it('stores encrypted account details and audits the owner-scoped creation',async()=>{
		const response=await POST(request({fullName:'Aurevia Customer',bankName:'Example Bank',accountNumber:'1234 567890',countryCode:'us',currency:'usd'}));
		expect(response.status).toBe(201);
		expect(mocks.destinationCreate).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
			userId:'owner-1',accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER,
			countryCode:'US',maskedLabel:'Example Bank · ••••7890',
			ciphertext:expect.not.stringContaining('1234567890'),
		})}));
		expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
			actorId:'owner-1',action:'WITHDRAWAL_BENEFICIARY_SAVED',
		})}));
	});

	it('rejects a cross-origin beneficiary mutation before storing details',async()=>{
		mocks.isAllowedMutationOrigin.mockReturnValue(false);
		const response=await POST(request({fullName:'Aurevia Customer',bankName:'Example Bank',accountNumber:'1234567890',countryCode:'US'}));
		expect(response.status).toBe(403);
		expect(mocks.requireUser).not.toHaveBeenCalled();
		expect(mocks.destinationCreate).not.toHaveBeenCalled();
	});
});
