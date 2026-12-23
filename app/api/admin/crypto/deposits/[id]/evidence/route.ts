import {NextResponse} from 'next/server';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {createPrivateSignedUrl,PrivateStorageError} from '@/lib/private-storage';
import {createEncryptedPrivateFileResponse,PrivateFileEncryptionError} from '@/lib/private-file-server';

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const admin=await requireAdmin();
		const {id}=await params;
		const deposit=await db.cryptoDeposit.findUnique({where:{id},select:{id:true,userId:true,evidenceKey:true}});
		if(!deposit)return NextResponse.json({error:'Crypto deposit not found.'},{status:404});
		if(!deposit.evidenceKey)return NextResponse.json({error:'No payment evidence is attached.'},{status:404});
		await db.auditLog.create({data:{actorId:admin.id,action:'CRYPTO_DEPOSIT_EVIDENCE_VIEWED',entity:'CRYPTO_DEPOSIT',entityId:deposit.id,metadata:{ownerId:deposit.userId}}});
		const encrypted=await createEncryptedPrivateFileResponse({area:'receipt',ownerId:deposit.userId,storageKey:deposit.evidenceKey,readerId:admin.id});
		if(encrypted)return encrypted;
		return NextResponse.json({url:await createPrivateSignedUrl('receipt',deposit.userId,deposit.evidenceKey)},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		if(error instanceof PrivateFileEncryptionError)return NextResponse.json({error:error.message},{status:error.status});
		return NextResponse.json({error:error instanceof Error&&error.message==='UNAUTHORIZED'?'Unauthorized':'Forbidden'},{status:error instanceof Error&&error.message==='UNAUTHORIZED'?401:403});
	}
}
