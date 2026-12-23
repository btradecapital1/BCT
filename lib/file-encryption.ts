export const fileEncryptionVersion=1;
export const fileEncryptionAlgorithm='RSA-OAEP-3072-SHA256';
export const recoveryKdfIterations=600_000;
export const encryptedFileOverheadBytes=28;
export type EncryptedPrivateFileArea='avatar'|'kyc'|'receipt'|'support'|'tax';

export type EncryptionIdentityRecord={
	version:number;
	algorithm:string;
	publicKey:string;
	recoveryCiphertext:string;
	recoverySalt:string;
	recoveryIv:string;
	recoveryIterations:number;
	recoveryVersion:number;
};

export type EncryptionRecipient={
	identityId:string;
	userId:string;
	version:number;
	publicKey:string;
};

export type WrappedFileKey={recipientIdentityId:string;wrappedFileKey:string};

function bytesToBase64Url(bytes:Uint8Array){
	let binary='';
	for(const byte of bytes)binary+=String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

function base64UrlToBytes(value:string){
	if(!/^[A-Za-z0-9_-]+$/.test(value))throw new TypeError('Encrypted key material is malformed.');
	const base64=value.replace(/-/g,'+').replace(/_/g,'/');
	const binary=atob(base64.padEnd(Math.ceil(base64.length/4)*4,'='));
	return Uint8Array.from(binary,char=>char.charCodeAt(0));
}

function aadForRecovery(userId:string){
	return new TextEncoder().encode(`aurevia:private-key-recovery:v1:${userId}`);
}

function aadForPrivateFile(area:EncryptedPrivateFileArea,ownerId:string){
	return new TextEncoder().encode(`aurevia:private-file:${area}:v${fileEncryptionVersion}:${ownerId}`);
}

async function deriveRecoveryKey(code:string,salt:Uint8Array){
	if(!/^[A-Za-z0-9_-]{40,64}$/.test(code))throw new TypeError('Enter the recovery code exactly as it was saved.');
	const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(code),'PBKDF2',false,['deriveKey']);
	return crypto.subtle.deriveKey(
		{name:'PBKDF2',hash:'SHA-256',salt,iterations:recoveryKdfIterations},
		material,
		{name:'AES-GCM',length:256},
		false,
		['encrypt','decrypt'],
	);
}

export async function createEncryptionIdentity(userId:string){
	if(!globalThis.crypto?.subtle)throw new Error('Secure browser cryptography is unavailable.');
	const pair=await crypto.subtle.generateKey(
		{name:'RSA-OAEP',modulusLength:3072,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},
		true,
		['encrypt','decrypt'],
	);
	const recoveryBytes=crypto.getRandomValues(new Uint8Array(32));
	const recoveryCode=bytesToBase64Url(recoveryBytes);
	const salt=crypto.getRandomValues(new Uint8Array(16));
	const iv=crypto.getRandomValues(new Uint8Array(12));
	const privateKeyBytes=new Uint8Array(await crypto.subtle.exportKey('pkcs8',pair.privateKey));
	let recoveryCiphertext:Uint8Array;
	let privateKey:CryptoKey;
	try{
		const recoveryKey=await deriveRecoveryKey(recoveryCode,salt);
		recoveryCiphertext=new Uint8Array(await crypto.subtle.encrypt(
			{name:'AES-GCM',iv,additionalData:aadForRecovery(userId)},
			recoveryKey,
			privateKeyBytes,
		));
		privateKey=await crypto.subtle.importKey(
			'pkcs8',
			privateKeyBytes,
			{name:'RSA-OAEP',hash:'SHA-256'},
			false,
			['decrypt'],
		);
	}finally{privateKeyBytes.fill(0)}
	const publicKey=new Uint8Array(await crypto.subtle.exportKey('spki',pair.publicKey));
	return {
		recoveryCode,
		privateKey,
		identity:{
			version:fileEncryptionVersion,
			algorithm:fileEncryptionAlgorithm,
			publicKey:bytesToBase64Url(publicKey),
			recoveryCiphertext:bytesToBase64Url(recoveryCiphertext),
			recoverySalt:bytesToBase64Url(salt),
			recoveryIv:bytesToBase64Url(iv),
			recoveryIterations:recoveryKdfIterations,
			recoveryVersion:1,
		} satisfies EncryptionIdentityRecord,
	};
}

export async function recoverEncryptionPrivateKey(userId:string,identity:EncryptionIdentityRecord,recoveryCode:string){
	if(identity.version!==fileEncryptionVersion||identity.algorithm!==fileEncryptionAlgorithm
		||identity.recoveryVersion!==1||identity.recoveryIterations!==recoveryKdfIterations){
		throw new TypeError('This encryption identity version is not supported by this browser.');
	}
	const key=await deriveRecoveryKey(recoveryCode,base64UrlToBytes(identity.recoverySalt));
	const privateKeyBytes=await crypto.subtle.decrypt(
		{name:'AES-GCM',iv:base64UrlToBytes(identity.recoveryIv),additionalData:aadForRecovery(userId)},
		key,
		base64UrlToBytes(identity.recoveryCiphertext),
	);
	try{
		return await crypto.subtle.importKey(
			'pkcs8',
			privateKeyBytes,
			{name:'RSA-OAEP',hash:'SHA-256'},
			false,
			['decrypt'],
		);
	}finally{
		new Uint8Array(privateKeyBytes).fill(0);
	}
}

export async function encryptPrivateFileForRecipients(
	fileBytes:Uint8Array,
	ownerId:string,
	area:EncryptedPrivateFileArea,
	recipients:EncryptionRecipient[],
){
	if(fileBytes.byteLength===0)throw new TypeError('Choose a non-empty private file.');
	if(!recipients.length)throw new TypeError('At least one authorized encryption recipient is required.');
	const uniqueRecipients=new Set(recipients.map(recipient=>recipient.identityId));
	if(uniqueRecipients.size!==recipients.length)throw new TypeError('Encryption recipients must be unique.');
	const rawFileKey=crypto.getRandomValues(new Uint8Array(32));
	try{
		const fileKey=await crypto.subtle.importKey('raw',rawFileKey,{name:'AES-GCM'},false,['encrypt']);
		const iv=crypto.getRandomValues(new Uint8Array(12));
		const encryptedBytes=new Uint8Array(await crypto.subtle.encrypt(
			{name:'AES-GCM',iv,additionalData:aadForPrivateFile(area,ownerId)},
			fileKey,
			fileBytes,
		));
		const ciphertext=new Uint8Array(iv.byteLength+encryptedBytes.byteLength);
		ciphertext.set(iv,0);
		ciphertext.set(encryptedBytes,iv.byteLength);
		const wrappedKeys=await Promise.all(recipients.map(async recipient=>{
			const publicKey=await crypto.subtle.importKey(
				'spki',
				base64UrlToBytes(recipient.publicKey),
				{name:'RSA-OAEP',hash:'SHA-256'},
				false,
				['encrypt'],
			);
			const wrapped=await crypto.subtle.encrypt({name:'RSA-OAEP'},publicKey,rawFileKey);
			return {recipientIdentityId:recipient.identityId,wrappedFileKey:bytesToBase64Url(new Uint8Array(wrapped))};
		}));
		return {ciphertext,wrappedKeys};
	}finally{rawFileKey.fill(0)}
}

export async function decryptPrivateFile(
	ciphertext:Uint8Array,
	ownerId:string,
	area:EncryptedPrivateFileArea,
	wrappedFileKey:string,
	privateKey:CryptoKey,
){
	if(privateKey.algorithm.name!=='RSA-OAEP'||privateKey.usages.indexOf('decrypt')===-1){
		throw new TypeError('A valid private decryption key is required.');
	}
	const rawFileKey=await crypto.subtle.decrypt({name:'RSA-OAEP'},privateKey,base64UrlToBytes(wrappedFileKey));
	if(rawFileKey.byteLength!==32)throw new TypeError('The wrapped profile-photo key is invalid.');
	let fileKey:CryptoKey;
	try{fileKey=await crypto.subtle.importKey('raw',rawFileKey,{name:'AES-GCM'},false,['decrypt'])}
	finally{new Uint8Array(rawFileKey).fill(0)}
	if(ciphertext.byteLength<28)throw new TypeError('Encrypted profile photo is incomplete.');
	const iv=ciphertext.subarray(0,12);
	const encryptedBytes=ciphertext.subarray(12);
	const photoBytes=await crypto.subtle.decrypt(
		{name:'AES-GCM',iv,additionalData:aadForPrivateFile(area,ownerId)},
		fileKey,
		encryptedBytes,
	);
	return new Uint8Array(photoBytes);
}

export function encryptProfilePhotoForRecipients(photoBytes:Uint8Array,ownerId:string,recipients:EncryptionRecipient[]){
	return encryptPrivateFileForRecipients(photoBytes,ownerId,'avatar',recipients);
}

export function decryptProfilePhoto(ciphertext:Uint8Array,ownerId:string,wrappedFileKey:string,privateKey:CryptoKey){
	return decryptPrivateFile(ciphertext,ownerId,'avatar',wrappedFileKey,privateKey);
}

export function encodeCryptoBytes(value:Uint8Array){
	return bytesToBase64Url(value);
}

export function decodeCryptoBytes(value:string){
	return base64UrlToBytes(value);
}
