import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	auditCreate:vi.fn(),
	createNuanceSessionToken:vi.fn(),
	rateLimit:vi.fn(),
	isAllowedMutationOrigin:vi.fn(()=>true),
}));

vi.mock('@/lib/auth',()=>({
	requireUser:mocks.requireUser,
	authFailureStatus:(error:unknown)=>error instanceof Error&&error.message==='UNAUTHORIZED'?401:error instanceof Error&&error.message==='FORBIDDEN'?403:null,
}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	auditLog:{create:mocks.auditCreate},
}}));
vi.mock('@/lib/nuance-live',()=>({
	createNuanceSessionToken:mocks.createNuanceSessionToken,
	NuanceApiError:class extends Error{
		readonly status:number;
		constructor(status:number){super('NUANCE_UPSTREAM_ERROR');this.status=status}
	},
}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:mocks.isAllowedMutationOrigin}));
vi.mock('@/lib/rate-limit',()=>({RateLimitError:class extends Error{},rateLimit:mocks.rateLimit}));

import {POST} from '@/app/api/assistant/nuance-token/route';
import {NuanceApiError} from '@/lib/nuance-live';

function request(origin='https://aurevia.test'){
	return new Request('https://aurevia.test/api/assistant/nuance-token',{
		method:'POST',
		headers:{origin},
	});
}

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireUser.mockResolvedValue({id:'user-1'});
	mocks.userFindUnique.mockResolvedValue({status:'ACTIVE'});
	mocks.createNuanceSessionToken.mockResolvedValue({
		token:'st_temporary',
		expiresAt:'2026-12-19T05:30:00.000Z',
		warnings:[],
		maxSessionSeconds:900,
	});
	mocks.auditCreate.mockResolvedValue({});
});

afterEach(()=>vi.restoreAllMocks());

describe('Nuance token authorization route',()=>{
	it('requires the current Aurevia user and returns only the temporary session token',async()=>{
		const response=await POST(request());
		const body=await response.json();

		expect(response.status).toBe(200);
		expect(body).toEqual({token:'st_temporary',expiresAt:'2026-12-19T05:30:00.000Z',maxSessionSeconds:900});
		expect(mocks.createNuanceSessionToken).toHaveBeenCalledWith('user-1');
		expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({
			data:expect.objectContaining({action:'AUREVIA_AI_NUANCE_SESSION_TOKEN_ISSUED'}),
		}));
		expect(JSON.stringify(mocks.auditCreate.mock.calls[0])).not.toContain('st_temporary');
		expect(response.headers.get('cache-control')).toBe('private, no-store');
	});

	it('rejects cross-origin and unauthenticated token requests',async()=>{
		mocks.isAllowedMutationOrigin.mockReturnValueOnce(false);
		const crossOrigin=await POST(request('https://attacker.example'));
		mocks.requireUser.mockRejectedValueOnce(new Error('UNAUTHORIZED'));
		const unauthenticated=await POST(request());

		expect(crossOrigin.status).toBe(403);
		expect(unauthenticated.status).toBe(401);
		expect(mocks.createNuanceSessionToken).not.toHaveBeenCalled();
	});

	it('does not return upstream error details when Nuance rejects the API key',async()=>{
		mocks.createNuanceSessionToken.mockRejectedValueOnce(new NuanceApiError(401));
		const response=await POST(request());
		const body=await response.json();

		expect(response.status).toBe(502);
		expect(body.error).toContain('Text assistance remains available');
		expect(JSON.stringify(body)).not.toContain('nk_');
		expect(mocks.auditCreate).not.toHaveBeenCalled();
	});
});
