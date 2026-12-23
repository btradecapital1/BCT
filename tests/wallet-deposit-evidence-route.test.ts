import {AccountMode,FundingStatus} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	fundingFindFirst:vi.fn(),
	fundingUpdateMany:vi.fn(),
	transaction:vi.fn(),
	rateLimit:vi.fn(),
	isAllowedMutationOrigin:vi.fn(),
	createPrivateObjectKey:vi.fn(),
	uploadPrivateObject:vi.fn(),
	deletePrivateObject:vi.fn(),
	createPrivateSignedUrl:vi.fn(),
	createEncryptedPrivateFileResponse:vi.fn(),
	createNotification:vi.fn(),
	notifyActiveAdmins:vi.fn(),
	sendSupportEmail:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	fundingRequest:{findFirst:mocks.fundingFindFirst},
	$transaction:mocks.transaction,
}}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:mocks.rateLimit}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:mocks.isAllowedMutationOrigin}));
vi.mock('@/lib/private-storage',()=>({
	PrivateStorageError:class PrivateStorageError extends Error {status=502},
	createPrivateObjectKey:mocks.createPrivateObjectKey,
	createPrivateSignedUrl:mocks.createPrivateSignedUrl,
	deletePrivateObject:mocks.deletePrivateObject,
	hasMatchingFileExtension:(filename:string,contentType:string)=>{
		const extension=/\.([A-Za-z0-9]+)$/.exec(filename)?.[1]?.toLowerCase();
		return contentType==='image/png'&&extension==='png'
			||contentType==='image/jpeg'&&['jpg','jpeg'].includes(extension||'')
			||contentType==='image/webp'&&extension==='webp'
			||contentType==='application/pdf'&&extension==='pdf';
	},
	uploadPrivateObject:mocks.uploadPrivateObject,
}));
vi.mock('@/lib/private-file-server',()=>({
	PrivateFileEncryptionError:class PrivateFileEncryptionError extends Error {status=502},
	createEncryptedPrivateFileResponse:mocks.createEncryptedPrivateFileResponse,
}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification,notifyActiveAdmins:mocks.notifyActiveAdmins}));
vi.mock('@/lib/email',()=>({
	emailDeliveryStatus:()=> 'not-configured',
	sendSupportEmail:mocks.sendSupportEmail,
}));

import {POST} from '@/app/api/wallet/[id]/receipt/route';

const pngBytes=Buffer.from([137,80,78,71,13,10,26,10]);
const receiptKey='user-1/123e4567-e89b-42d3-a456-426614174000.png';

function requestWithFile(file:File){
	const form=new FormData();
	form.append('file',file,file.name);
	return new Request('https://aurevia.test/api/wallet/funding-1/receipt',{
		method:'POST',
		headers:{origin:'https://aurevia.test'},
		body:form,
	});
}

describe('private deposit screenshot uploads',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE'});
		mocks.fundingFindFirst.mockResolvedValue({
			id:'funding-1',userId:'user-1',accountMode:AccountMode.REAL,
			amount:'25.00',currency:'USD',status:FundingStatus.PENDING_REVIEW,receiptKey:null,
		});
		mocks.fundingUpdateMany.mockResolvedValue({count:1});
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({
			fundingRequest:{updateMany:mocks.fundingUpdateMany},
			auditLog:{create:vi.fn().mockResolvedValue({})},
		}));
		mocks.rateLimit.mockReturnValue(undefined);
		mocks.isAllowedMutationOrigin.mockReturnValue(true);
		mocks.createPrivateObjectKey.mockReturnValue(receiptKey);
		mocks.uploadPrivateObject.mockResolvedValue(undefined);
		mocks.deletePrivateObject.mockResolvedValue(true);
		mocks.createNotification.mockResolvedValue(undefined);
		mocks.notifyActiveAdmins.mockResolvedValue(undefined);
		mocks.sendSupportEmail.mockResolvedValue({sent:false,reason:'not-configured'});
	});

	it('stores one private screenshot and confirms that no balance was credited',async()=>{
		const response=await POST(requestWithFile(new File([pngBytes],'payment.png',{type:'image/png'})),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({receiptUploaded:true,fundsCredited:false});
		expect(mocks.createPrivateObjectKey).toHaveBeenCalledWith('receipt','user-1','image/png');
		expect(mocks.uploadPrivateObject).toHaveBeenCalledWith('receipt','user-1',receiptKey,pngBytes,'image/png');
		expect(mocks.fundingUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
			where:expect.objectContaining({id:'funding-1',userId:'user-1',receiptKey:null}),
			data:{receiptKey},
		}));
	});

	it('rejects duplicate evidence before uploading another object',async()=>{
		mocks.fundingFindFirst.mockResolvedValue({id:'funding-1',receiptKey:'user-1/existing.png'});

		const response=await POST(requestWithFile(new File([pngBytes],'payment.png',{type:'image/png'})),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(409);
		expect(mocks.uploadPrivateObject).not.toHaveBeenCalled();
	});

	it('rejects a cross-origin evidence upload before authenticating or storing a file',async()=>{
		mocks.isAllowedMutationOrigin.mockReturnValue(false);

		const response=await POST(requestWithFile(new File([pngBytes],'payment.png',{type:'image/png'})),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(403);
		expect(mocks.requireUser).not.toHaveBeenCalled();
		expect(mocks.uploadPrivateObject).not.toHaveBeenCalled();
	});

	it('rejects non-image evidence for deposit screenshot review',async()=>{
		const pdf=Buffer.from('%PDF-1.7');
		const response=await POST(requestWithFile(new File([pdf],'payment.pdf',{type:'application/pdf'})),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(415);
		expect(mocks.uploadPrivateObject).not.toHaveBeenCalled();
	});

	it('cleans up a concurrently uploaded object when another request wins the evidence claim',async()=>{
		mocks.fundingUpdateMany.mockResolvedValue({count:0});

		const response=await POST(requestWithFile(new File([pngBytes],'payment.png',{type:'image/png'})),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(409);
		expect(mocks.deletePrivateObject).toHaveBeenCalledWith('receipt','user-1',receiptKey);
	});
});
