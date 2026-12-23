import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	envelopeFindFirst:vi.fn(),
	identityFindFirst:vi.fn(),
	createPrivateSignedUrl:vi.fn(),
}));

vi.mock('@/lib/db',()=>({db:{
	privateFileKeyEnvelope:{findFirst:mocks.envelopeFindFirst},
	userEncryptionIdentity:{findFirst:mocks.identityFindFirst},
}}));
vi.mock('@/lib/private-storage',()=>({
	createPrivateSignedUrl:mocks.createPrivateSignedUrl,
	PrivateStorageError:class PrivateStorageError extends Error{status=503},
}));

import {createEncryptedPrivateFileResponse,encryptedPrivateFileMime,PrivateFileEncryptionError} from '@/lib/private-file-server';

describe('encrypted private-file retrieval',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.createPrivateSignedUrl.mockResolvedValue('https://storage.example.test/private.enc');
		vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(new Uint8Array(33))));
	});

	it('returns ciphertext only after matching the reader identity envelope',async()=>{
		mocks.envelopeFindFirst
			.mockResolvedValueOnce({id:'any-envelope'})
			.mockResolvedValueOnce({wrappedFileKey:'A'.repeat(512),contentType:'application/pdf',originalSize:5});
		mocks.identityFindFirst.mockResolvedValue({id:'reader-identity'});

		const response=await createEncryptedPrivateFileResponse({
			area:'tax',ownerId:'owner-1',storageKey:'owner-1/file.enc',readerId:'admin-1',
		});

		expect(response?.headers.get('content-type')).toBe(encryptedPrivateFileMime);
		expect(response?.headers.get('x-aurevia-file-key')).toBe('A'.repeat(512));
		expect(response?.headers.get('x-aurevia-file-size')).toBe('5');
		expect(new Uint8Array(await response!.arrayBuffer())).toEqual(new Uint8Array(33));
		expect(mocks.createPrivateSignedUrl).toHaveBeenCalledWith('tax','owner-1','owner-1/file.enc');
	});

	it('fails closed when an encrypted object has no envelope metadata',async()=>{
		mocks.envelopeFindFirst.mockResolvedValue(null);

		await expect(createEncryptedPrivateFileResponse({
			area:'tax',ownerId:'owner-1',storageKey:'owner-1/file.enc',readerId:'admin-1',
		})).rejects.toMatchObject({status:503});
		expect(mocks.createPrivateSignedUrl).not.toHaveBeenCalled();
	});

	it('denies a reader without a matching envelope before fetching ciphertext',async()=>{
		mocks.envelopeFindFirst.mockResolvedValueOnce({id:'any-envelope'}).mockResolvedValueOnce(null);
		mocks.identityFindFirst.mockResolvedValue({id:'reader-identity'});

		await expect(createEncryptedPrivateFileResponse({
			area:'tax',ownerId:'owner-1',storageKey:'owner-1/file.enc',readerId:'other-admin',
		})).rejects.toBeInstanceOf(PrivateFileEncryptionError);
		expect(mocks.createPrivateSignedUrl).not.toHaveBeenCalled();
	});
});
