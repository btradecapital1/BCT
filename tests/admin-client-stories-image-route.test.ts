import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireAdmin:vi.fn(),
	storyFindFirst:vi.fn(),
	updateMany:vi.fn(),
	auditCreate:vi.fn(),
	transaction:vi.fn(),
	createPrivateObjectKey:vi.fn(),
	createPrivateSignedUrl:vi.fn(),
	deletePrivateObject:vi.fn(),
	hasMatchingFileExtension:vi.fn(),
	isPrivateObjectKeyOwnedBy:vi.fn(),
	uploadPrivateObject:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireAdmin:mocks.requireAdmin}));
vi.mock('@/lib/db',()=>({db:{
	clientStory:{findFirst:mocks.storyFindFirst},
	$transaction:mocks.transaction,
}}));
vi.mock('@/lib/private-storage',()=>({
	createPrivateObjectKey:mocks.createPrivateObjectKey,
	createPrivateSignedUrl:mocks.createPrivateSignedUrl,
	deletePrivateObject:mocks.deletePrivateObject,
	hasMatchingFileExtension:mocks.hasMatchingFileExtension,
	isPrivateObjectKeyOwnedBy:mocks.isPrivateObjectKeyOwnedBy,
	uploadPrivateObject:mocks.uploadPrivateObject,
	PrivateStorageError:class PrivateStorageError extends Error{status=503;},
}));

import {DELETE,POST} from '@/app/api/admin/client-stories/image/route';

const priorImage='storage://client-stories/client-story-1/00000000-0000-4000-8000-000000000001.png';
const pngBytes=Buffer.from([137,80,78,71,13,10,26,10,0]);

function uploadRequest(file=new File([pngBytes],'portrait.png',{type:'image/png'})){
	const form=new FormData();
	form.set('storyId','client-story-1');
	form.set('file',file);
	return new Request('https://aurevia.example/api/admin/client-stories/image',{method:'POST',body:form});
}

function deleteRequest(){
	return new Request('https://aurevia.example/api/admin/client-stories/image',{
		method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({storyId:'client-story-1'}),
	});
}

describe('admin client story photo routes',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireAdmin.mockResolvedValue({id:'admin-1'});
		mocks.storyFindFirst.mockResolvedValue({id:'client-story-1',imageReference:null,updatedAt:new Date(),publicationStatus:'DRAFT'});
		mocks.updateMany.mockResolvedValue({count:1});
		mocks.auditCreate.mockResolvedValue({});
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({
			clientStory:{updateMany:mocks.updateMany},
			auditLog:{create:mocks.auditCreate},
		}));
		mocks.createPrivateObjectKey.mockReturnValue('client-story-1/00000000-0000-4000-8000-000000000002.png');
		mocks.createPrivateSignedUrl.mockResolvedValue('https://private.example/signed-image');
		mocks.deletePrivateObject.mockResolvedValue(true);
		mocks.hasMatchingFileExtension.mockReturnValue(true);
		mocks.isPrivateObjectKeyOwnedBy.mockReturnValue(true);
		mocks.uploadPrivateObject.mockResolvedValue(undefined);
	});

	it('uploads and persists a validated private photo and cleans up its replaced predecessor',async()=>{
		mocks.storyFindFirst.mockResolvedValueOnce({id:'client-story-1',imageReference:priorImage});

		const response=await POST(uploadRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			imageReference:'storage://client-stories/client-story-1/00000000-0000-4000-8000-000000000002.png',
			imageUrl:'https://private.example/signed-image',
			previousPhotoCleanupPending:false,
		});
		expect(mocks.uploadPrivateObject).toHaveBeenCalledWith(
			'clientStory','client-story-1',
			'client-story-1/00000000-0000-4000-8000-000000000002.png',
			pngBytes,'image/png',
		);
		expect(mocks.deletePrivateObject).toHaveBeenCalledWith(
			'clientStory','client-story-1',
			'client-story-1/00000000-0000-4000-8000-000000000001.png',
		);
		expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({
			data:expect.objectContaining({action:'CLIENT_STORY_IMAGE_UPLOADED',actorId:'admin-1'}),
		}));
	});

	it('does not allow removal while a story is publicly visible',async()=>{
		mocks.storyFindFirst.mockResolvedValueOnce({
			id:'client-story-1',imageReference:priorImage,updatedAt:new Date(),publicationStatus:'PUBLISHED',
		});

		const response=await DELETE(deleteRequest());

		expect(response.status).toBe(409);
		expect(mocks.updateMany).not.toHaveBeenCalled();
		expect(mocks.deletePrivateObject).not.toHaveBeenCalled();
	});

	it('removes a draft photo from the record before cleaning up its private object',async()=>{
		mocks.storyFindFirst.mockResolvedValueOnce({
			id:'client-story-1',imageReference:priorImage,updatedAt:new Date(),publicationStatus:'DRAFT',
		});
		mocks.deletePrivateObject.mockImplementation(async()=>{
			expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
				data:{imageReference:null},
			}));
			return true;
		});

		const response=await DELETE(deleteRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({removed:true,cleanupPending:false});
		expect(mocks.deletePrivateObject).toHaveBeenCalled();
	});

	it('reports completed removal while flagging failed private-object cleanup',async()=>{
		mocks.storyFindFirst.mockResolvedValueOnce({
			id:'client-story-1',imageReference:priorImage,updatedAt:new Date(),publicationStatus:'DRAFT',
		});
		mocks.deletePrivateObject.mockResolvedValueOnce(false);

		const response=await DELETE(deleteRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({removed:true,cleanupPending:true});
	});

	it('does not upload a photo when administrator authorization fails',async()=>{
		mocks.requireAdmin.mockRejectedValueOnce(new Error('UNAUTHORIZED'));

		const response=await POST(uploadRequest());

		expect(response.status).toBe(401);
		expect(mocks.uploadPrivateObject).not.toHaveBeenCalled();
		expect(mocks.storyFindFirst).not.toHaveBeenCalled();
	});
});
