import {Role,UserStatus} from '@prisma/client';
import {z} from 'zod';
import {db} from '@/lib/db';
import {
	encryptedFileOverheadBytes,
	fileEncryptionAlgorithm,
	fileEncryptionVersion,
	type EncryptedPrivateFileArea,
} from '@/lib/file-encryption';
import {createPrivateSignedUrl,PrivateStorageError} from '@/lib/private-storage';

export const encryptedPrivateFileMime='application/vnd.aurevia.encrypted-file';
const envelopeSchema=z.object({
	version:z.literal(fileEncryptionVersion),
	fileName:z.string().min(1).max(255).regex(/^[^\u0000-\u001f\u007f]+$/),
	contentType:z.string().min(1).max(128),
	originalSize:z.number().int().positive(),
	ownerIdentityId:z.string().min(1).max(128),
	ownerEnvelope:z.string().min(400).max(1000).regex(/^[A-Za-z0-9_-]+$/),
	adminEnvelopes:z.array(z.object({
		recipientIdentityId:z.string().min(1).max(128),
		wrappedFileKey:z.string().min(400).max(1000).regex(/^[A-Za-z0-9_-]+$/),
	}).strict()).max(100),
	sha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export type PrivateFileUploadMetadata=z.infer<typeof envelopeSchema>;
export type PrivateFileKeyEnvelopeRow={
	ownerId:string;
	area:EncryptedPrivateFileArea;
	storageKey:string;
	recipientIdentityId:string;
	wrappedFileKey:string;
	contentType:string;
	originalSize:number;
};

const allowedTypes:Record<EncryptedPrivateFileArea,readonly string[]>={
	avatar:['image/webp'],
	kyc:['application/pdf','image/jpeg','image/png','image/webp'],
	receipt:['application/pdf','image/jpeg','image/png','image/webp'],
	support:['application/pdf','image/jpeg','image/png','image/webp'],
	tax:['application/pdf','image/jpeg','image/png','image/webp'],
};

export class PrivateFileEncryptionError extends Error {
	constructor(message:string,readonly status=400){super(message);this.name='PrivateFileEncryptionError';}
}

export function parsePrivateFileUploadMetadata(value:unknown,area:EncryptedPrivateFileArea,ciphertextSize:number){
	const parsed=envelopeSchema.safeParse(value);
	if(!parsed.success)throw new PrivateFileEncryptionError('Encrypted file metadata is invalid.');
	if(!allowedTypes[area].includes(parsed.data.contentType)){
		throw new PrivateFileEncryptionError('This private file type is not supported.',415);
	}
	if(ciphertextSize!==parsed.data.originalSize+encryptedFileOverheadBytes){
		throw new PrivateFileEncryptionError('Encrypted file size does not match its metadata.');
	}
	return parsed.data;
}

export async function createPrivateFileKeyEnvelopeRows(
	ownerId:string,
	area:EncryptedPrivateFileArea,
	storageKey:string,
	metadata:PrivateFileUploadMetadata,
):Promise<PrivateFileKeyEnvelopeRow[]>{
	const ownerIdentity=await db.userEncryptionIdentity.findFirst({
		where:{
			id:metadata.ownerIdentityId,userId:ownerId,revokedAt:null,
			version:fileEncryptionVersion,algorithm:fileEncryptionAlgorithm,
		},
		select:{id:true},
	});
	if(!ownerIdentity)throw new PrivateFileEncryptionError('Set up or recover file encryption before uploading private files.',409);
	const [admins,adminCount]=await Promise.all([
		db.userEncryptionIdentity.findMany({
			where:{
				revokedAt:null,version:fileEncryptionVersion,algorithm:fileEncryptionAlgorithm,
				user:{role:Role.ADMIN,status:UserStatus.ACTIVE},userId:{not:ownerId},
			},
			select:{id:true},
		}),
		db.user.count({where:{role:Role.ADMIN,status:UserStatus.ACTIVE,id:{not:ownerId}}}),
	]);
	if(admins.length!==adminCount){
		throw new PrivateFileEncryptionError('All active administrators must enroll in file encryption before private files can be uploaded.',409);
	}
	const submittedIds=metadata.adminEnvelopes.map(envelope=>envelope.recipientIdentityId);
	const currentIds=admins.map(admin=>admin.id);
	if(new Set(submittedIds).size!==submittedIds.length
		||submittedIds.length!==currentIds.length
		||currentIds.some(id=>!submittedIds.includes(id))){
		throw new PrivateFileEncryptionError('Administrator encryption recipients changed. Refresh and retry the upload.',409);
	}
	return [
		{
			ownerId,area,storageKey,recipientIdentityId:ownerIdentity.id,
			wrappedFileKey:metadata.ownerEnvelope,contentType:metadata.contentType,originalSize:metadata.originalSize,
		},
		...metadata.adminEnvelopes.map(envelope=>({
			ownerId,area,storageKey,recipientIdentityId:envelope.recipientIdentityId,
			wrappedFileKey:envelope.wrappedFileKey,contentType:metadata.contentType,originalSize:metadata.originalSize,
		})),
	];
}

export async function createEncryptedPrivateFileResponse(input:{
	area:EncryptedPrivateFileArea;
	ownerId:string;
	storageKey:string;
	readerId:string;
}):Promise<Response|null>{
	const anyEnvelope=await db.privateFileKeyEnvelope.findFirst({
		where:{ownerId:input.ownerId,area:input.area,storageKey:input.storageKey},
		select:{id:true},
	});
	if(!anyEnvelope&&!input.storageKey.endsWith('.enc'))return null;
	if(!anyEnvelope)throw new PrivateFileEncryptionError('Encrypted file authorization metadata is unavailable.',503);
	const identity=await db.userEncryptionIdentity.findFirst({
		where:{
			userId:input.readerId,revokedAt:null,
			version:fileEncryptionVersion,algorithm:fileEncryptionAlgorithm,
		},
		select:{id:true},
	});
	if(!identity)throw new PrivateFileEncryptionError('Set up or recover file encryption in Settings to view this private file.',403);
	const envelope=await db.privateFileKeyEnvelope.findFirst({
		where:{
			ownerId:input.ownerId,area:input.area,storageKey:input.storageKey,
			recipientIdentityId:identity.id,revokedAt:null,
			recipientIdentity:{is:{
				userId:input.readerId,revokedAt:null,
				version:fileEncryptionVersion,algorithm:fileEncryptionAlgorithm,
			}},
		},
		select:{wrappedFileKey:true,contentType:true,originalSize:true},
	});
	if(!envelope)throw new PrivateFileEncryptionError('This account is not an authorized recipient for the private file.',403);
	if(!envelope.contentType||!allowedTypes[input.area].includes(envelope.contentType)
		||typeof envelope.originalSize!=='number'||!Number.isSafeInteger(envelope.originalSize)||envelope.originalSize<1){
		throw new PrivateFileEncryptionError('Encrypted private-file metadata is unavailable.',503);
	}
	const signedUrl=await createPrivateSignedUrl(input.area,input.ownerId,input.storageKey);
	let storageResponse:Response;
	try{storageResponse=await fetch(signedUrl,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8_000)})}
	catch{throw new PrivateStorageError('Private file storage is temporarily unavailable.',503)}
	if(!storageResponse.ok)throw new PrivateStorageError('Private file storage is temporarily unavailable.',503);
	const ciphertext=await storageResponse.arrayBuffer();
	if(ciphertext.byteLength!==envelope.originalSize+encryptedFileOverheadBytes){
		throw new PrivateStorageError('Encrypted private file data is invalid.',503);
	}
	return new Response(ciphertext,{status:200,headers:{
		'Cache-Control':'private, no-store',
		'Content-Type':encryptedPrivateFileMime,
		'Content-Length':String(ciphertext.byteLength),
		'X-BtradeCapital-File-Version':String(fileEncryptionVersion),
		'X-BtradeCapital-File-Content-Type':envelope.contentType,
		'X-BtradeCapital-File-Size':String(envelope.originalSize),
		'X-BtradeCapital-File-Key':envelope.wrappedFileKey,
		'X-Content-Type-Options':'nosniff',
	}});
}
