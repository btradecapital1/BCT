import {AccountMode,WithdrawalDestinationType} from '@prisma/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {encryptWithdrawalBeneficiary} from '@/lib/withdrawal-beneficiary';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),userFindUnique:vi.fn(),destinationFindFirst:vi.fn(),transaction:vi.fn(),
	findFirst:vi.fn(),findMany:vi.fn(),update:vi.fn(),deleteMany:vi.fn(),auditCreate:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({authFailureStatus:()=>0,requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:mocks.userFindUnique},withdrawalDestination:{findFirst:mocks.destinationFindFirst},$transaction:mocks.transaction}}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:()=>true}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:()=>undefined}));

import {DELETE,GET,PATCH} from '@/app/api/wallet/withdrawal-beneficiaries/[id]/route';

const originalKey=process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY;
const details={fullName:'Aurevia Customer',bankName:'Example Bank',accountNumber:'1234567890',countryCode:'US',currency:'USD',accountType:'PERSONAL' as const,preferred:false};
const params=Promise.resolve({id:'destination-1'});
const mutationRequest=(method:'PATCH'|'DELETE',body?:unknown)=>new Request('https://aurevia.test/api/wallet/withdrawal-beneficiaries/destination-1',{
	method,headers:{origin:'https://aurevia.test','content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),
});

afterEach(()=>{
	if(originalKey===undefined)delete process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY;
	else process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY=originalKey;
});

beforeEach(()=>{
	vi.clearAllMocks();
	process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY=Buffer.alloc(32,8).toString('base64');
	const encrypted=encryptWithdrawalBeneficiary(details);
	const current={id:'destination-1',userId:'owner-1',accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER,nickname:'Aurevia Customer',countryCode:'US',maskedLabel:'Example Bank · ••••7890',...encrypted};
	mocks.requireUser.mockResolvedValue({id:'owner-1'});
	mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE'});
	mocks.findFirst.mockResolvedValue(current);
	mocks.destinationFindFirst.mockResolvedValue(current);
	mocks.findMany.mockResolvedValue([]);
	mocks.update.mockImplementation(async({where,data}:{where:{id:string};data:Record<string,unknown>})=>({id:where.id,nickname:data.nickname,countryCode:data.countryCode,maskedLabel:data.maskedLabel,updatedAt:new Date()}));
	mocks.deleteMany.mockResolvedValue({count:1});
	mocks.auditCreate.mockResolvedValue({});
	mocks.transaction.mockImplementation(async(callback:(transaction:unknown)=>Promise<unknown>)=>callback({
		withdrawalDestination:{findFirst:mocks.findFirst,findMany:mocks.findMany,update:mocks.update,deleteMany:mocks.deleteMany},
		auditLog:{create:mocks.auditCreate},
	}));
});

describe('saved withdrawal beneficiary item routes',()=>{
	it('returns encrypted details only after owner scoping and masks details on update',async()=>{
		const detailResponse=await GET(new Request('https://aurevia.test'),{params});
		expect(detailResponse.status).toBe(200);
		expect((await detailResponse.json()).beneficiary.details).toMatchObject(details);
		expect(mocks.destinationFindFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id:'destination-1',userId:'owner-1',accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER}}));

		const response=await PATCH(mutationRequest('PATCH',{bankName:'Updated Bank',accountType:'BUSINESS'}),{params});
		expect(response.status).toBe(200);
		expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({maskedLabel:'Updated Bank · ••••7890',ciphertext:expect.any(String)})}));
		const body=await response.json();
		expect(body.beneficiary.maskedLabel).toBe('Updated Bank · ••••7890');
		expect(JSON.stringify(body)).not.toContain(details.accountNumber);
		expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({action:'WITHDRAWAL_BENEFICIARY_UPDATED'})}));
	});

	it('does not disclose or mutate another user’s beneficiary',async()=>{
		mocks.findFirst.mockResolvedValue(null);
		const response=await PATCH(mutationRequest('PATCH',{nickname:'Unauthorized edit'}),{params});
		expect(response.status).toBe(404);
		expect(mocks.update).not.toHaveBeenCalled();
	});

	it('deletes only the authenticated owner’s beneficiary and audits the removal',async()=>{
		const response=await DELETE(mutationRequest('DELETE'),{params});
		expect(response.status).toBe(200);
		expect(mocks.deleteMany).toHaveBeenCalledWith({where:{id:'destination-1',userId:'owner-1',accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER}});
		expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({action:'WITHDRAWAL_BENEFICIARY_REMOVED',entityId:'destination-1'})}));
	});
});
