import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireAdmin:vi.fn(),
	getNuanceUsage:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireAdmin:mocks.requireAdmin}));
vi.mock('@/lib/nuance-live',()=>({
	getNuanceUsage:mocks.getNuanceUsage,
	NuanceApiError:class extends Error{
		readonly status:number;
		constructor(status:number){super('NUANCE_UPSTREAM_ERROR');this.status=status}
	},
}));

import {GET} from '@/app/api/admin/assistant/nuance-usage/route';

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireAdmin.mockResolvedValue({id:'admin-1'});
	mocks.getNuanceUsage.mockResolvedValue({
		availableCredits:5_000_000,
		pricePerHour:6_000_000,
		activeSessions:1,
		concurrentConversations:4,
		hourlyConversations:12,
	});
});

afterEach(()=>vi.restoreAllMocks());

describe('Nuance usage administrator route',()=>{
	it('returns normalized usage only to an administrator',async()=>{
		const response=await GET();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			availableCredits:5_000_000,
			pricePerHour:6_000_000,
			activeSessions:1,
			concurrentConversations:4,
			hourlyConversations:12,
		});
		expect(response.headers.get('cache-control')).toBe('private, no-store');
	});

	it('does not request Nuance usage for unauthorized users',async()=>{
		mocks.requireAdmin.mockRejectedValueOnce(new Error('FORBIDDEN'));
		const response=await GET();

		expect(response.status).toBe(403);
		expect(mocks.getNuanceUsage).not.toHaveBeenCalled();
	});

	it('does not expose upstream credentials or error details',async()=>{
		mocks.getNuanceUsage.mockRejectedValueOnce(new Error('NUANCE_NOT_CONFIGURED'));
		const response=await GET();
		const body=await response.json();

		expect(response.status).toBe(503);
		expect(body.error).toContain('not configured');
		expect(JSON.stringify(body)).not.toContain('NUANCE_API_KEY');
	});
});
