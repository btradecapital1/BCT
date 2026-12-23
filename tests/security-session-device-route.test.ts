import {createHash} from 'node:crypto';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	updateMany:vi.fn(),
	isAllowedMutationOrigin:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({
	authFailureStatus:vi.fn(()=>500),
	requireUser:mocks.requireUser,
}));
vi.mock('@/lib/db',()=>({db:{securitySession:{updateMany:mocks.updateMany}}}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:mocks.isAllowedMutationOrigin}));

import {PUT} from '@/app/api/security/sessions/device/route';

function request(deviceId='c24b73c4-5c0d-4ed1-84e6-cb056a72ce1a'){
	return new Request('https://aurevia.test/api/security/sessions/device',{
		method:'PUT',
		headers:{'content-type':'application/json'},
		body:JSON.stringify({deviceId}),
	});
}

describe('current-session device association',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1',sessionHash:'session-hash'});
		mocks.isAllowedMutationOrigin.mockReturnValue(true);
		mocks.updateMany.mockResolvedValue({count:1});
	});

	it('stores only a one-way device hash on the current active session',async()=>{
		const deviceId='c24b73c4-5c0d-4ed1-84e6-cb056a72ce1a';
		const response=await PUT(request(deviceId));

		expect(response.status).toBe(200);
		expect(mocks.updateMany).toHaveBeenCalledWith({
			where:{userId:'user-1',sessionHash:'session-hash',revokedAt:null,expiresAt:{gt:expect.any(Date)}},
			data:{deviceIdHash:createHash('sha256').update(deviceId).digest('hex')},
		});
		expect(JSON.stringify(mocks.updateMany.mock.calls)).not.toContain(deviceId);
	});

	it('does not associate a device when the current session is revoked',async()=>{
		mocks.updateMany.mockResolvedValue({count:0});

		const response=await PUT(request());

		expect(response.status).toBe(401);
		expect(mocks.updateMany).toHaveBeenCalledOnce();
	});

	it('rejects cross-origin and invalid device requests before writing',async()=>{
		mocks.isAllowedMutationOrigin.mockReturnValue(false);
		expect((await PUT(request())).status).toBe(403);
		expect(mocks.updateMany).not.toHaveBeenCalled();

		mocks.isAllowedMutationOrigin.mockReturnValue(true);
		expect((await PUT(request('not-a-device-id'))).status).toBe(400);
		expect(mocks.updateMany).not.toHaveBeenCalled();
	});
});
