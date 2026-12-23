import {afterEach,describe,expect,it,vi} from 'vitest';

vi.mock('@/lib/openai-client',()=>({AUREVIA_AI_SYSTEM_PROMPT:'You are Aurevia AI.'}));

import {createNuanceSessionToken,getNuanceUsage,NuanceApiError,nuanceEndUserId} from '@/lib/nuance-live';

afterEach(()=>{
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('Nuance Live server integration',()=>{
	it('mints a short-lived, user-bound token using the documented server API',async()=>{
		vi.stubEnv('NUANCE_API_KEY','nk_test_secret');
		const fetchMock=vi.fn().mockResolvedValue(new Response(JSON.stringify({
			token:'st_session_token',
			expires_at:'2026-12-19T05:30:00.000Z',
			warnings:[],
		}),{status:201,headers:{'content-type':'application/json'}}));
		vi.stubGlobal('fetch',fetchMock);

		const result=await createNuanceSessionToken('user-private-id');
		const [url,init]=fetchMock.mock.calls[0] as [string,RequestInit];
		const requestBody=JSON.parse(String(init.body)) as Record<string,unknown>;

		expect(url).toBe('https://api.nuancelabs.ai/session-tokens');
		expect(init.method).toBe('POST');
		expect(new Headers(init.headers).get('authorization')).toBe('Bearer nk_test_secret');
		expect(requestBody).toMatchObject({
			personality:{persona_id:'mira',system_prompt:'You are Aurevia AI.'},
			end_user_id:nuanceEndUserId('user-private-id'),
			interface_setup:{
				video:{input:{camera:false}},
				delegation:{type:'responses'},
			},
		});
		expect(result).toEqual({
			token:'st_session_token',
			expiresAt:'2026-12-19T05:30:00.000Z',
			warnings:[],
			maxSessionSeconds:900,
		});
		expect(JSON.stringify(result)).not.toContain('nk_test_secret');
	});

	it('fails closed when the API key is missing',async()=>{
		vi.stubEnv('NUANCE_API_KEY','');
		const fetchMock=vi.fn();
		vi.stubGlobal('fetch',fetchMock);

		await expect(createNuanceSessionToken('user-1')).rejects.toThrow('NUANCE_NOT_CONFIGURED');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('fails closed when Nuance drops the authenticated account tool',async()=>{
		vi.stubEnv('NUANCE_API_KEY','nk_test_secret');
		vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({
			token:'st_session_token',
			expires_at:'2026-12-19T05:30:00.000Z',
			warnings:['Tool get_my_account_overview was not registered'],
		}),{status:201,headers:{'content-type':'application/json'}})));

		await expect(createNuanceSessionToken('user-1')).rejects.toThrow('NUANCE_ACCOUNT_TOOL_UNAVAILABLE');
	});

	it('does not expose the upstream error body for an invalid API key',async()=>{
		vi.stubEnv('NUANCE_API_KEY','nk_test_secret');
		vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('nk_test_secret rejected',{status:401})));

		const error=await createNuanceSessionToken('user-1').catch(value=>value);
		expect(error).toBeInstanceOf(NuanceApiError);
		expect(error).toMatchObject({status:401,message:'NUANCE_UPSTREAM_ERROR'});
		expect(String(error)).not.toContain('nk_test_secret');
	});

	it('reads only normalized usage fields from the official usage response',async()=>{
		vi.stubEnv('NUANCE_API_KEY','nk_test_secret');
		const fetchMock=vi.fn().mockResolvedValue(new Response(JSON.stringify({
			billing:{available:5_000_000,per_hour:6_000_000},
			limits:{concurrent_sessions:4,hourly_conversations:12,api_keys:2},
			active_sessions:1,
		}),{status:200,headers:{'content-type':'application/json'}}));
		vi.stubGlobal('fetch',fetchMock);

		await expect(getNuanceUsage()).resolves.toEqual({
			availableCredits:5_000_000,
			pricePerHour:6_000_000,
			activeSessions:1,
			concurrentConversations:4,
			hourlyConversations:12,
		});
		expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.nuancelabs.ai/usage');
	});
});
