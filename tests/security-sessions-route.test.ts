import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	findMany:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{securitySession:{findMany:mocks.findMany}}}));
vi.mock('@/lib/notifications',()=>({createNotification:vi.fn()}));
vi.mock('@/lib/security-auth',()=>({verifyAccountCredentials:vi.fn()}));
vi.mock('@/lib/security-notifications',()=>({sendSecurityEmail:vi.fn()}));

import {GET} from '@/app/api/security/sessions/route';

const activeSession={
	id:'session-1',
	sessionHash:'current-session-hash',
	deviceIdHash:'one-way-device-hash',
	deviceLabel:'Browser on Desktop',
	createdAt:new Date('2026-12-01T10:00:00.000Z'),
	lastActivityAt:new Date('2026-12-02T10:00:00.000Z'),
	expiresAt:new Date('2026-12-02T18:00:00.000Z'),
};

function missingColumn(column:string){
	return Object.assign(new Error('Database schema does not contain the selected column.'),{
		code:'P2022',
		meta:{column},
	});
}

describe('active security sessions route',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1',sessionHash:'current-session-hash'});
		mocks.findMany.mockResolvedValue([activeSession]);
	});

	it('returns sessions without exposing session or device hashes',async()=>{
		const response=await GET();
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result).toMatchObject({
			deviceAssociationAvailable:true,
			sessions:[{
				id:'session-1',
				deviceAssociated:true,
				current:true,
			}],
		});
		expect(JSON.stringify(result)).not.toContain('one-way-device-hash');
		expect(JSON.stringify(result)).not.toContain('current-session-hash');
	});

	it('lists sessions when only the optional device-association column is not migrated',async()=>{
		mocks.findMany
			.mockRejectedValueOnce(missingColumn('SecuritySession.deviceIdHash'))
			.mockResolvedValueOnce([{...activeSession,deviceIdHash:undefined}]);

		const response=await GET();
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result).toMatchObject({
			deviceAssociationAvailable:false,
			sessions:[{id:'session-1',deviceAssociated:false,current:true}],
		});
		expect(mocks.findMany).toHaveBeenCalledTimes(2);
	});

	it('does not mask unrelated schema failures',async()=>{
		mocks.findMany.mockRejectedValue(missingColumn('SecuritySession.deviceLabel'));
		const errorLog=vi.spyOn(console,'error').mockImplementation(()=>{});

		try{
			const response=await GET();

			expect(response.status).toBe(503);
			expect(await response.json()).toEqual({error:'Unable to load active sessions.'});
			expect(mocks.findMany).toHaveBeenCalledOnce();
		}finally{
			errorLog.mockRestore();
		}
	});
});
