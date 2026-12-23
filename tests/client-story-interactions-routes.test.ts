import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	requireAdmin:vi.fn(),
	userFindUnique:vi.fn(),
	storyFindFirst:vi.fn(),
	commentFindMany:vi.fn(),
	commentCreate:vi.fn(),
	commentCount:vi.fn(),
	commentFindUnique:vi.fn(),
	commentDeleteMany:vi.fn(),
	commentUpdateMany:vi.fn(),
	commentFindUniqueOrThrow:vi.fn(),
	likeFindUnique:vi.fn(),
	likeCount:vi.fn(),
	likeUpsert:vi.fn(),
	likeDeleteMany:vi.fn(),
	auditCreate:vi.fn(),
	transaction:vi.fn(),
	rateLimit:vi.fn(),
	clientIp:vi.fn(),
	session:vi.fn(),
}));

vi.mock('next-auth',()=>({getServerSession:mocks.session}));
vi.mock('@/lib/auth-options',()=>({authOptions:{}}));
vi.mock('@/lib/auth',()=>({
	requireUser:mocks.requireUser,
	requireAdmin:mocks.requireAdmin,
	authFailureStatus:(error:unknown)=>error instanceof Error&&error.message==='UNAUTHORIZED'?401:error instanceof Error&&error.message==='FORBIDDEN'?403:null,
}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	clientStory:{findFirst:mocks.storyFindFirst},
	clientStoryComment:{
		findMany:mocks.commentFindMany,
		create:mocks.commentCreate,
		count:mocks.commentCount,
		findUnique:mocks.commentFindUnique,
		deleteMany:mocks.commentDeleteMany,
		updateMany:mocks.commentUpdateMany,
		findUniqueOrThrow:mocks.commentFindUniqueOrThrow,
	},
	clientStoryLike:{
		findUnique:mocks.likeFindUnique,
		count:mocks.likeCount,
		upsert:mocks.likeUpsert,
		deleteMany:mocks.likeDeleteMany,
	},
	auditLog:{create:mocks.auditCreate},
	$transaction:mocks.transaction,
}}));
vi.mock('@/lib/distributed-rate-limit',()=>({distributedRateLimit:mocks.rateLimit}));
vi.mock('@/lib/request-ip',()=>({trustedProxyClientIp:mocks.clientIp}));

import {GET as getComments,POST as postComment} from '@/app/api/client-stories/[storyId]/comments/route';
import {GET as getLikes,POST as setLike} from '@/app/api/client-stories/[storyId]/likes/route';
import {GET as getAdminComments,PATCH as moderateComment} from '@/app/api/admin/client-stories/comments/route';
import {GET as getInteractionLikes,POST as postInteractionLike,DELETE as deleteInteractionLike} from '@/app/api/interactions/like/route';
import {GET as getInteractionComments,POST as postInteractionComment} from '@/app/api/interactions/comments/route';
import {DELETE as deleteInteractionComment} from '@/app/api/interactions/comments/[id]/route';

const params=Promise.resolve({storyId:'story-1'});
const commentRequest=(body:unknown)=>new Request('https://aurevia.example/api/client-stories/story-1/comments',{
	method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
});

describe('client story comments and likes',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.requireAdmin.mockResolvedValue({id:'admin-1'});
		mocks.userFindUnique.mockResolvedValue({id:'user-1',role:'USER',status:'ACTIVE',accountRestricted:false});
		mocks.storyFindFirst.mockResolvedValue({id:'story-1'});
		mocks.commentFindMany.mockResolvedValue([{id:'comment-1',content:'A helpful experience.',createdAt:new Date('2026-01-02T00:00:00Z')}]);
		mocks.commentCreate.mockResolvedValue({id:'comment-2',content:'New comment.',createdAt:new Date(),status:'PENDING'});
		mocks.commentCount.mockResolvedValue(2);
		mocks.commentFindUnique.mockResolvedValue({id:'comment-1',userId:'user-1',storyId:'story-1',status:'APPROVED'});
		mocks.commentDeleteMany.mockResolvedValue({count:1});
		mocks.commentUpdateMany.mockResolvedValue({count:1});
		mocks.commentFindUniqueOrThrow.mockResolvedValue({id:'comment-2',storyId:'story-1',status:'APPROVED'});
		mocks.likeFindUnique.mockResolvedValue({id:'like-1'});
		mocks.likeCount.mockResolvedValue(7);
		mocks.likeUpsert.mockResolvedValue({id:'like-1'});
		mocks.likeDeleteMany.mockResolvedValue({count:1});
		mocks.auditCreate.mockResolvedValue({});
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({
			clientStoryComment:{
				updateMany:mocks.commentUpdateMany,
				findUniqueOrThrow:mocks.commentFindUniqueOrThrow,
				deleteMany:mocks.commentDeleteMany,
			},
			auditLog:{create:mocks.auditCreate},
		}));
		mocks.rateLimit.mockResolvedValue(undefined);
		mocks.clientIp.mockReturnValue('192.0.2.10');
		mocks.session.mockResolvedValue(null);
	});

	it('shows approved comments with a privacy-preserving public label',async()=>{
		const response=await getComments(new Request('https://aurevia.example/api/client-stories/story-1/comments'),{params});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			comments:[{id:'comment-1',content:'A helpful experience.',authorLabel:'Aurevia member'}],
		});
		expect(mocks.commentFindMany).toHaveBeenCalledWith(expect.objectContaining({
			where:{storyId:'story-1',status:'APPROVED'},
			take:50,
		}));
	});

	it('shows a signed-in author their private comments with delete permission',async()=>{
		mocks.session.mockResolvedValueOnce({user:{id:'user-1',role:'USER'}});
		mocks.commentFindMany.mockResolvedValueOnce([{
			id:'comment-2',userId:'user-1',content:'Awaiting review.',status:'PENDING',createdAt:new Date(),
		}]);
		const response=await getComments(new Request('https://aurevia.example/api/client-stories/story-1/comments'),{params});

		expect(await response.json()).toMatchObject({
			comments:[{id:'comment-2',authorLabel:'You',status:'PENDING',canDelete:true}],
			commentCount:2,
		});
		expect(mocks.commentFindMany).toHaveBeenCalledWith(expect.objectContaining({
			where:{storyId:'story-1',OR:[{status:'APPROVED'},{userId:'user-1',status:{in:['PENDING','REJECTED']}}]},
		}));
	});

	it('stores authenticated comments as pending for moderation',async()=>{
		const response=await postComment(commentRequest({content:'  New comment.  '}),{params});

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({comment:{status:'PENDING'},message:'Your comment was submitted for administrator review.'});
		expect(mocks.commentCreate).toHaveBeenCalledWith(expect.objectContaining({
			data:{storyId:'story-1',userId:'user-1',content:'New comment.',status:'PENDING'},
		}));
		expect(mocks.rateLimit).toHaveBeenCalledWith('client-story-comment-user:user-1',3,60*60_000);
		expect(mocks.rateLimit).toHaveBeenCalledWith('client-story-comment-ip:192.0.2.10',12,60*60_000);
	});

	it('rejects control characters before storing comment content',async()=>{
		const response=await postComment(commentRequest({content:'unsafe\u0000text'}),{params});

		expect(response.status).toBe(400);
		expect(mocks.commentCreate).not.toHaveBeenCalled();
	});

	it('returns a current account like state and an actual server count',async()=>{
		const response=await getLikes(new Request('https://aurevia.example/api/client-stories/story-1/likes'),{params});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({liked:true,likeCount:7});
		expect(mocks.likeCount).toHaveBeenCalledWith({where:{storyId:'story-1'}});
	});

	it('applies desired like state idempotently and validates each account',async()=>{
		const response=await setLike(new Request('https://aurevia.example/api/client-stories/story-1/likes',{
			method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({liked:true}),
		}),{params});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({liked:true,likeCount:7});
		expect(mocks.likeUpsert).toHaveBeenCalledWith(expect.objectContaining({
			where:{storyId_userId:{storyId:'story-1',userId:'user-1'}},
			create:{storyId:'story-1',userId:'user-1'},
		}));
		expect(mocks.likeDeleteMany).not.toHaveBeenCalled();
	});

	it('does not count a like when the account is restricted',async()=>{
		mocks.userFindUnique.mockResolvedValueOnce({id:'user-1',role:'USER',status:'ACTIVE',accountRestricted:true});

		const response=await setLike(new Request('https://aurevia.example/api/client-stories/story-1/likes',{
			method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({liked:true}),
		}),{params});

		expect(response.status).toBe(403);
		expect(mocks.likeUpsert).not.toHaveBeenCalled();
	});

	it('allows administrators to approve pending comments and records the moderation action',async()=>{
		const response=await moderateComment(new Request('https://aurevia.example/api/admin/client-stories/comments',{
			method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({commentId:'comment-2',status:'APPROVED'}),
		}));

		expect(response.status).toBe(200);
		expect(mocks.commentUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
			where:{id:'comment-2',status:'PENDING'},
			data:expect.objectContaining({status:'APPROVED',moderatedById:'admin-1'}),
		}));
		expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({
			data:expect.objectContaining({
				action:'CLIENT_STORY_COMMENT_APPROVED',
				entity:'CLIENT_STORY_COMMENT',
				metadata:{storyId:'story-1',status:'APPROVED'},
			}),
		}));
	});

	it('keeps moderation details behind administrator authorization',async()=>{
		mocks.requireAdmin.mockRejectedValueOnce(new Error('FORBIDDEN'));

		const response=await getAdminComments();

		expect(response.status).toBe(403);
		expect(mocks.commentFindMany).not.toHaveBeenCalled();
	});

	it('exposes persisted like state and count through the internal API',async()=>{
		const response=await getInteractionLikes(new Request('https://aurevia.example/api/interactions/like?storyId=story-1'));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({liked:true,likeCount:7});
		expect(mocks.likeCount).toHaveBeenCalledWith({where:{storyId:'story-1'}});
	});

	it('maps POST and DELETE to the database like operations',async()=>{
		const postResponse=await postInteractionLike(new Request('https://aurevia.example/api/interactions/like',{
			method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({storyId:'story-1'}),
		}));
		const deleteResponse=await deleteInteractionLike(new Request('https://aurevia.example/api/interactions/like?storyId=story-1',{method:'DELETE'}));

		expect(postResponse.status).toBe(200);
		expect(deleteResponse.status).toBe(200);
		expect(await deleteResponse.json()).toEqual({liked:false,likeCount:7});
		expect(mocks.likeUpsert).toHaveBeenCalledTimes(1);
		expect(mocks.likeDeleteMany).toHaveBeenCalledWith({where:{storyId:'story-1',userId:'user-1'}});
	});

	it('loads approved comments and submits new comments through the internal API',async()=>{
		const getResponse=await getInteractionComments(new Request('https://aurevia.example/api/interactions/comments?storyId=story-1'));
		const postResponse=await postInteractionComment(new Request('https://aurevia.example/api/interactions/comments',{
			method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({storyId:'story-1',content:'New comment.'}),
		}));

		expect(getResponse.status).toBe(200);
		expect(await getResponse.json()).toMatchObject({comments:[{authorLabel:'Aurevia member'}],commentCount:2});
		expect(postResponse.status).toBe(201);
		expect(await postResponse.json()).toMatchObject({comment:{status:'PENDING',canDelete:true},commentCount:2});
	});

	it('allows users to delete their own comments and returns the fresh approved count',async()=>{
		mocks.session.mockResolvedValueOnce({user:{id:'user-1',role:'USER'}});
		const response=await deleteInteractionComment(
			new Request('https://aurevia.example/api/interactions/comments/comment-1',{method:'DELETE'}),
			{params:Promise.resolve({id:'comment-1'})},
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({deleted:true,commentCount:2});
		expect(mocks.commentDeleteMany).toHaveBeenCalledWith({where:{id:'comment-1',userId:'user-1'}});
	});

	it('allows administrators to remove comments and records the moderation action',async()=>{
		mocks.session.mockResolvedValueOnce({user:{id:'admin-1',role:'ADMIN'}});
		const response=await deleteInteractionComment(
			new Request('https://aurevia.example/api/interactions/comments/comment-1',{method:'DELETE'}),
			{params:Promise.resolve({id:'comment-1'})},
		);

		expect(response.status).toBe(200);
		expect(mocks.commentDeleteMany).toHaveBeenCalledWith({where:{id:'comment-1'}});
		expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({
			data:expect.objectContaining({action:'CLIENT_STORY_COMMENT_DELETED',entityId:'comment-1'}),
		}));
	});

	it('does not let a user delete another user’s comment',async()=>{
		mocks.session.mockResolvedValueOnce({user:{id:'user-1',role:'USER'}});
		mocks.commentFindUnique.mockResolvedValueOnce({id:'comment-1',userId:'another-user',storyId:'story-1',status:'APPROVED'});
		const response=await deleteInteractionComment(
			new Request('https://aurevia.example/api/interactions/comments/comment-1',{method:'DELETE'}),
			{params:Promise.resolve({id:'comment-1'})},
		);

		expect(response.status).toBe(403);
		expect(mocks.commentDeleteMany).not.toHaveBeenCalled();
	});

	it('requires authentication before looking up a comment for deletion',async()=>{
		mocks.requireUser.mockRejectedValueOnce(new Error('UNAUTHORIZED'));
		const response=await deleteInteractionComment(
			new Request('https://aurevia.example/api/interactions/comments/comment-1',{method:'DELETE'}),
			{params:Promise.resolve({id:'comment-1'})},
		);

		expect(response.status).toBe(401);
		expect(mocks.commentFindUnique).not.toHaveBeenCalled();
	});
});
