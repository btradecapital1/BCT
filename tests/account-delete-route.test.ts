import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	transaction:vi.fn(),
	userFindUnique:vi.fn(),
	deleteAccountData:vi.fn(),
	rateLimit:vi.fn(),
	passwordCompare:vi.fn(),
	deletePrivateObject:vi.fn(),
}));

vi.mock('bcryptjs',()=>({default:{compare:mocks.passwordCompare}}));
vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:mocks.userFindUnique},$transaction:mocks.transaction}}));
vi.mock('@/lib/account-deletion',()=>({deleteAccountData:mocks.deleteAccountData}));
vi.mock('@/lib/private-storage',()=>({deletePrivateObject:mocks.deletePrivateObject}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:mocks.rateLimit}));

import {POST} from '@/app/api/account/delete/route';

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireUser.mockResolvedValue({id:'user-1'});
	mocks.transaction.mockImplementation(async(operation:(tx:unknown)=>unknown)=>operation({}));
	mocks.userFindUnique.mockResolvedValue({email:'user@example.invalid',passwordHash:'hash',status:'ACTIVE'});
	mocks.deleteAccountData.mockResolvedValue({avatar:null,replayed:false});
	mocks.rateLimit.mockReturnValue(undefined);
	mocks.passwordCompare.mockResolvedValue(true);
	mocks.deletePrivateObject.mockResolvedValue(true);
});

const request=()=>new Request('http://localhost/api/account/delete',{
	method:'POST',
	headers:{'content-type':'application/json'},
	body:JSON.stringify({password:'CorrectPassword42',confirmation:'DELETE'}),
});

describe('account-deletion serializable transaction retry',()=>{
	it('retries a serialization conflict without repeating a committed deactivation',async()=>{
		mocks.transaction.mockRejectedValueOnce(Object.assign(new Error('serialization conflict'),{code:'P2034'}));

		const response=await POST(request());

		expect(response.status).toBe(200);
		expect(mocks.transaction).toHaveBeenCalledTimes(2);
		expect(mocks.deleteAccountData).toHaveBeenCalledOnce();
	});

	it('stops after three serialization conflicts',async()=>{
		const errorLog=vi.spyOn(console,'error').mockImplementation(()=>{});
		mocks.transaction.mockRejectedValue(Object.assign(new Error('serialization conflict'),{code:'P2034'}));

		try{
			const response=await POST(request());
			expect(response.status).toBe(500);
			expect(mocks.transaction).toHaveBeenCalledTimes(3);
			expect(mocks.deleteAccountData).not.toHaveBeenCalled();
		}finally{
			errorLog.mockRestore();
		}
	});
});
