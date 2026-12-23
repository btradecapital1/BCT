import {NextResponse} from 'next/server';
import {getServerSession} from 'next-auth';
import {z} from 'zod';
import {authOptions} from '@/lib/auth-options';
import {assertCurrentTermsAccepted,authFailureStatus} from '@/lib/auth';
import {db} from '@/lib/db';
import {decodeCryptoBytes,fileEncryptionAlgorithm,fileEncryptionVersion,recoveryKdfIterations} from '@/lib/file-encryption';
import {webcrypto} from 'node:crypto';

const noStore={'Cache-Control':'private, no-store'};
const identitySchema=z.object({
	version:z.literal(fileEncryptionVersion),
	algorithm:z.literal(fileEncryptionAlgorithm),
	publicKey:z.string().min(300).max(2000).regex(/^[A-Za-z0-9_-]+$/),
	recoveryCiphertext:z.string().min(1000).max(8000).regex(/^[A-Za-z0-9_-]+$/),
	recoverySalt:z.string().length(22).regex(/^[A-Za-z0-9_-]+$/),
	recoveryIv:z.string().length(16).regex(/^[A-Za-z0-9_-]+$/),
	recoveryIterations:z.literal(recoveryKdfIterations),
	recoveryVersion:z.literal(1),
}).strict();

async function currentUser(){
	const session=await getServerSession(authOptions);
	if(!session?.user?.id)throw new Error('UNAUTHORIZED');
	if(session.user.role!=='USER'&&session.user.role!=='ADMIN')throw new Error('FORBIDDEN');
	await assertCurrentTermsAccepted(session.user.id);
	const user=await db.user.findUnique({where:{id:session.user.id},select:{id:true,status:true,role:true}});
	if(!user||user.status!=='ACTIVE')throw new Error('FORBIDDEN');
	return user;
}

export async function GET(){
	try{
		const user=await currentUser();
		const identity=await db.userEncryptionIdentity.findFirst({
			where:{userId:user.id,revokedAt:null},
			select:{
				id:true,version:true,algorithm:true,publicKey:true,recoveryCiphertext:true,
				recoverySalt:true,recoveryIv:true,recoveryIterations:true,recoveryVersion:true,
			},
		});
		return NextResponse.json({identity},{headers:noStore});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status,headers:noStore});
		console.error('[file-encryption] Identity lookup failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Encryption identity is temporarily unavailable.'},{status:503,headers:noStore});
	}
}

export async function POST(request:Request){
	try{
		const user=await currentUser();
		let payload:unknown;
		try{payload=await request.json()}
		catch{return NextResponse.json({error:'Encryption identity data is invalid.'},{status:400,headers:noStore})}
		const parsed=identitySchema.safeParse(payload);
		if(!parsed.success)return NextResponse.json({error:'Encryption identity data is invalid.'},{status:400,headers:noStore});
		let imported:CryptoKey;
		try{
			imported=await webcrypto.subtle.importKey(
				'spki',
				decodeCryptoBytes(parsed.data.publicKey),
				{name:'RSA-OAEP',hash:'SHA-256'},
				true,
				['encrypt'],
			);
		}catch{return NextResponse.json({error:'Encryption public key is invalid.'},{status:400,headers:noStore})}
		if(imported.algorithm.name!=='RSA-OAEP'||(imported.algorithm as RsaHashedKeyAlgorithm).modulusLength!==3072){
			return NextResponse.json({error:'A 3072-bit RSA-OAEP public key is required.'},{status:400,headers:noStore});
		}
		try{
			if(decodeCryptoBytes(parsed.data.recoverySalt).byteLength!==16
				||decodeCryptoBytes(parsed.data.recoveryIv).byteLength!==12
				||decodeCryptoBytes(parsed.data.recoveryCiphertext).byteLength<800){
				return NextResponse.json({error:'Recovery-encrypted key material is invalid.'},{status:400,headers:noStore});
			}
		}catch{return NextResponse.json({error:'Recovery-encrypted key material is invalid.'},{status:400,headers:noStore})}

		const existing=await db.userEncryptionIdentity.findFirst({
			where:{userId:user.id,revokedAt:null},
			select:{id:true,publicKey:true,recoveryCiphertext:true,recoverySalt:true,recoveryIv:true},
		});
		if(existing){
			const sameIdentity=existing.publicKey===parsed.data.publicKey
				&&existing.recoveryCiphertext===parsed.data.recoveryCiphertext
				&&existing.recoverySalt===parsed.data.recoverySalt
				&&existing.recoveryIv===parsed.data.recoveryIv;
			if(!sameIdentity)return NextResponse.json({error:'An active encryption identity already exists. Recover it instead of replacing it.'},{status:409,headers:noStore});
			return NextResponse.json({
				identity:{id:existing.id,version:parsed.data.version,algorithm:parsed.data.algorithm,publicKey:existing.publicKey},
			},{headers:noStore});
		}
		const identity=await db.$transaction(async tx=>{
			const created=await tx.userEncryptionIdentity.create({
				data:{
					userId:user.id,
					version:parsed.data.version,
					algorithm:parsed.data.algorithm,
					publicKey:parsed.data.publicKey,
					recoveryCiphertext:parsed.data.recoveryCiphertext,
					recoverySalt:parsed.data.recoverySalt,
					recoveryIv:parsed.data.recoveryIv,
					recoveryIterations:parsed.data.recoveryIterations,
					recoveryVersion:parsed.data.recoveryVersion,
				},
				select:{id:true,version:true,algorithm:true,publicKey:true},
			});
			await tx.auditLog.create({
				data:{actorId:user.id,action:'FILE_ENCRYPTION_IDENTITY_CREATED',entity:'USER_ENCRYPTION_IDENTITY',entityId:created.id,metadata:{algorithm:created.algorithm,version:created.version}},
			});
			return created;
		});
		return NextResponse.json({identity},{status:201,headers:noStore});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status,headers:noStore});
		if(error&&typeof error==='object'&&'code' in error&&error.code==='P2002'){
			return NextResponse.json({error:'An encryption identity already exists. Recover it instead of replacing it.'},{status:409,headers:noStore});
		}
		console.error('[file-encryption] Identity registration failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Encryption identity registration is temporarily unavailable.'},{status:503,headers:noStore});
	}
}
