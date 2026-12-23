import {beforeEach,describe,expect,it,vi} from 'vitest';
import {Prisma} from '@prisma/client';

const mocks=vi.hoisted(()=>({
	storyFindMany:vi.fn(),
	viewGroupBy:vi.fn(),
	likeGroupBy:vi.fn(),
	likeFindMany:vi.fn(),
	commentGroupBy:vi.fn(),
}));

vi.mock('@/lib/db',()=>({db:{
	clientStory:{findMany:mocks.storyFindMany},
	clientStoryEngagement:{groupBy:mocks.viewGroupBy},
	clientStoryLike:{groupBy:mocks.likeGroupBy,findMany:mocks.likeFindMany},
	clientStoryComment:{groupBy:mocks.commentGroupBy},
}}));
vi.mock('@/lib/private-storage',()=>({createPrivateSignedUrl:vi.fn()}));

import {getPublishedClientStories} from '../lib/client-stories';

describe('published client stories',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.storyFindMany.mockResolvedValue([{
			id:'story-1',
			displayName:'Client One',
			country:null,
			cityOrRegion:null,
			title:null,
			quote:'A published testimonial.',
			imageReference:null,
			rating:5,
			source:'admin',
			userId:null,
			verifiedClient:false,
			withdrawal:null,
			withdrawalAmount:null,
			currency:null,
			showWithdrawalAmount:false,
			displayCurrency:null,
		}]);
		mocks.viewGroupBy.mockResolvedValue([{storyId:'story-1',_count:{_all:12}}]);
		mocks.likeGroupBy.mockResolvedValue([{storyId:'story-1',_count:{_all:3}}]);
		mocks.likeFindMany.mockResolvedValue([{storyId:'story-1'}]);
		mocks.commentGroupBy.mockResolvedValue([{storyId:'story-1',_count:{_all:2}}]);
	});

	it('returns database-counted views for published testimonials',async()=>{
		const stories=await getPublishedClientStories();

		expect(stories[0].viewCount).toBe(12);
		expect(mocks.viewGroupBy).toHaveBeenCalledWith(expect.objectContaining({
			by:['storyId'],
			where:{storyId:{in:['story-1']}},
		}));
	});

	it('returns genuine likes, approved-comment counts, and the signed-in user like state',async()=>{
		const stories=await getPublishedClientStories('user-1');

		expect(stories[0]).toMatchObject({
			likeCount:3,
			commentCount:2,
			likedByCurrentUser:true,
			interactionsAvailable:true,
		});
		expect(mocks.commentGroupBy).toHaveBeenCalledWith(expect.objectContaining({
			where:{storyId:{in:['story-1']},status:'APPROVED'},
		}));
	});

	it('returns zero views when the published story has no recorded views',async()=>{
		mocks.viewGroupBy.mockResolvedValue([]);

		const stories=await getPublishedClientStories();

		expect(stories[0].viewCount).toBe(0);
	});

	it('does not present unavailable database view counts as zero',async()=>{
		const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
		mocks.viewGroupBy.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Engagement table is missing.',{
			code:'P2021',
			clientVersion:'test',
		}));

		const stories=await getPublishedClientStories();

		expect(stories[0]).toMatchObject({
			quote:'A published testimonial.',
			rating:5,
			viewCount:null,
		});
		expect(warning).toHaveBeenCalledWith(
			'[client-stories] Per-story view counts are unavailable because the engagement table is missing.',
			{errorCode:'P2021'},
		);
	});

	it('does not present interaction counts as zero until interaction tables exist',async()=>{
		const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
		mocks.likeGroupBy.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('Interaction table is missing.',{
			code:'P2021',
			clientVersion:'test',
		}));

		const stories=await getPublishedClientStories();

		expect(stories[0]).toMatchObject({
			likeCount:null,
			commentCount:null,
			likedByCurrentUser:null,
			interactionsAvailable:false,
		});
		expect(warning).toHaveBeenCalledWith(
			'[client-stories] Likes and comments are unavailable because the interaction tables are missing.',
			{errorCode:'P2021'},
		);
	});

	it('does not hide other engagement query errors',async()=>{
		const error=new Error('Database connection failed.');
		mocks.viewGroupBy.mockRejectedValue(error);

		await expect(getPublishedClientStories()).rejects.toBe(error);
	});
});
