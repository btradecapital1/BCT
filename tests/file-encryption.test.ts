import {describe,expect,it} from 'vitest';
import {createEncryptionIdentity,decryptPrivateFile,decryptProfilePhoto,encryptPrivateFileForRecipients,encryptProfilePhotoForRecipients,recoverEncryptionPrivateKey} from '../lib/file-encryption';

describe('browser end-to-end file encryption',()=>{
	it('encrypts profile bytes for both owner and authorized admin, then decrypts in their browsers',async()=>{
		const owner=await createEncryptionIdentity('owner-1');
		const admin=await createEncryptionIdentity('admin-1');
		const input=new TextEncoder().encode('private profile photo bytes');
		const encrypted=await encryptProfilePhotoForRecipients(input,'owner-1',[
			{identityId:'owner-key',userId:'owner-1',version:1,publicKey:owner.identity.publicKey},
			{identityId:'admin-key',userId:'admin-1',version:1,publicKey:admin.identity.publicKey},
		]);

		expect(encrypted.ciphertext).not.toEqual(input);
		expect(encrypted.wrappedKeys).toHaveLength(2);
		const ownerKey=await recoverEncryptionPrivateKey('owner-1',owner.identity,owner.recoveryCode);
		const adminKey=await recoverEncryptionPrivateKey('admin-1',admin.identity,admin.recoveryCode);
		const ownerPhoto=await decryptProfilePhoto(encrypted.ciphertext,'owner-1',encrypted.wrappedKeys[0].wrappedFileKey,ownerKey);
		const adminPhoto=await decryptProfilePhoto(encrypted.ciphertext,'owner-1',encrypted.wrappedKeys[1].wrappedFileKey,adminKey);
		expect(new TextDecoder().decode(ownerPhoto)).toBe('private profile photo bytes');
		expect(new TextDecoder().decode(adminPhoto)).toBe('private profile photo bytes');
	});

	it('requires the recovery code to decrypt the stored private-key envelope',async()=>{
		const generated=await createEncryptionIdentity('owner-2');
		const wrongCode=`${generated.recoveryCode[0]==='A'?'B':'A'}${generated.recoveryCode.slice(1)}`;
		await expect(recoverEncryptionPrivateKey('owner-2',generated.identity,wrongCode))
			.rejects.toBeInstanceOf(Error);
	});

	it('binds generic private-file ciphertext to its area and authorized identities',async()=>{
		const owner=await createEncryptionIdentity('owner-file');
		const admin=await createEncryptionIdentity('admin-file');
		const input=new TextEncoder().encode('private receipt evidence');
		const encrypted=await encryptPrivateFileForRecipients(input,'owner-file','receipt',[
			{identityId:'owner-file-key',userId:'owner-file',version:1,publicKey:owner.identity.publicKey},
			{identityId:'admin-file-key',userId:'admin-file',version:1,publicKey:admin.identity.publicKey},
		]);
		const adminKey=await recoverEncryptionPrivateKey('admin-file',admin.identity,admin.recoveryCode);

		const plaintext=await decryptPrivateFile(encrypted.ciphertext,'owner-file','receipt',encrypted.wrappedKeys[1].wrappedFileKey,adminKey);
		expect(new TextDecoder().decode(plaintext)).toBe('private receipt evidence');
		await expect(decryptPrivateFile(encrypted.ciphertext,'owner-file','support',encrypted.wrappedKeys[1].wrappedFileKey,adminKey))
			.rejects.toBeInstanceOf(Error);
	});

	it('rejects ciphertext tampering and wrong-file ownership context',async()=>{
		const owner=await createEncryptionIdentity('owner-3');
		const encrypted=await encryptProfilePhotoForRecipients(
			new TextEncoder().encode('confidential'),
			'owner-3',
			[{identityId:'owner-key',userId:'owner-3',version:1,publicKey:owner.identity.publicKey}],
		);
		const key=await recoverEncryptionPrivateKey('owner-3',owner.identity,owner.recoveryCode);
		const modified=encrypted.ciphertext.slice();
		modified[modified.length-1]^=1;
		await expect(decryptProfilePhoto(modified,'owner-3',encrypted.wrappedKeys[0].wrappedFileKey,key))
			.rejects.toBeInstanceOf(Error);
		await expect(decryptProfilePhoto(encrypted.ciphertext,'different-owner',encrypted.wrappedKeys[0].wrappedFileKey,key))
			.rejects.toBeInstanceOf(Error);
	});
});
