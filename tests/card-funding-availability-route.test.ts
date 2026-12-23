import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({requireUser:vi.fn()}));

vi.mock('@/lib/auth',()=>({
	requireUser:mocks.requireUser,
	authFailureStatus:(error:unknown)=>error instanceof Error&&error.message==='UNAUTHORIZED'?401:null,
}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:()=>true}));

import {POST} from '@/app/api/bank/cards/[cardId]/funding/route';

describe('digital card funding availability',()=>{
	beforeEach(()=>vi.clearAllMocks());

	it('fails closed until card delivery and a funding provider are configured',async()=>{
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		const response=await POST(new Request('https://aurevia.test/api/bank/cards/card-1/funding',{method:'POST'}));

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			error:expect.stringContaining('No funds were moved.'),
		});
	});

	it('does not disclose funding status to a signed-out user',async()=>{
		mocks.requireUser.mockRejectedValue(new Error('UNAUTHORIZED'));
		const response=await POST(new Request('https://aurevia.test/api/bank/cards/card-1/funding',{method:'POST'}));

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({error:'Unauthorized'});
	});
});
