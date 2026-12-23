import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	cookieGet:vi.fn(),
	create:vi.fn(),
	findFirst:vi.fn(),
	getServerSession:vi.fn(),
	rateLimit:vi.fn(),
	clientIp:vi.fn(),
}));

vi.mock('next/headers',()=>({cookies:vi.fn(async()=>({get:mocks.cookieGet}))}));
vi.mock('next-auth',()=>({getServerSession:mocks.getServerSession}));
vi.mock('@/lib/auth-options',()=>({authOptions:{}}));
vi.mock('@/lib/db',()=>({db:{
	clientStory:{findFirst:mocks.findFirst},
	clientStoryEngagement:{create:mocks.create},
}}));
vi.mock('@/lib/distributed-rate-limit',()=>({distributedRateLimit:mocks.rateLimit}));
vi.mock('@/lib/request-ip',()=>({trustedProxyClientIp:mocks.clientIp}));

import {Prisma} from '@prisma/client';
import {POST} from '../app/api/client-stories/[storyId]/engagement/route';

describe('client story view tracking',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.cookieGet.mockReturnValue(undefined);
		mocks.create.mockResolvedValue({});
		mocks.findFirst.mockResolvedValue({id:'story-1'});
		mocks.getServerSession.mockResolvedValue(null);
		mocks.rateLimit.mockResolvedValue(undefined);
		mocks.clientIp.mockReturnValue('192.0.2.4');
	});

	afterEach(()=>vi.restoreAllMocks());

	it('records a published story view with a hashed anonymous visitor and sets its cookie',async()=>{
		const response=await POST(new Request('https://example.test/api/client-stories/story-1/engagement',{method:'POST'}),{params:Promise.resolve({storyId:'story-1'})});
		const [{data}]=mocks.create.mock.calls[0];

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({recorded:true});
		expect(data.storyId).toBe('story-1');
		expect(data.viewerKey).toMatch(/^[a-f0-9]{64}$/);
		expect(data.day).toBeInstanceOf(Date);
		expect(response.headers.get('set-cookie')).toContain('aurevia_client_story_visitor=');
	});

	it('does not track a story that is not publicly published',async()=>{
		mocks.findFirst.mockResolvedValue(null);

		const response=await POST(new Request('https://example.test/api/client-stories/missing/engagement',{method:'POST'}),{params:Promise.resolve({storyId:'missing'})});

		expect(response.status).toBe(404);
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it('limits public view events by trusted client IP before looking up the story',async()=>{
		mocks.rateLimit.mockRejectedValueOnce(new Error('RATE_LIMITED'));

		const response=await POST(new Request('https://example.test/api/client-stories/story-1/engagement',{method:'POST'}),{params:Promise.resolve({storyId:'story-1'})});

		expect(response.status).toBe(429);
		expect(mocks.rateLimit).toHaveBeenCalledWith('client-story-view-ip:192.0.2.4',120,60_000);
		expect(mocks.findFirst).not.toHaveBeenCalled();
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it('treats a repeated same-day visitor view as already recorded',async()=>{
		mocks.cookieGet.mockReturnValue({value:'00000000-0000-4000-8000-000000000001'});
		mocks.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate',{
			code:'P2002',
			clientVersion:'test',
		}));

		const response=await POST(new Request('https://example.test/api/client-stories/story-1/engagement',{method:'POST'}),{params:Promise.resolve({storyId:'story-1'})});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({recorded:false});
	});
});
