import {NextResponse} from 'next/server';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {createPrivateSignedUrl,PrivateStorageError} from '@/lib/private-storage';
import {createEncryptedPrivateFileResponse,PrivateFileEncryptionError} from '@/lib/private-file-server';

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const user=await requireUser();
		const {id}=await params;
		const deposit=await db.cryptoDeposit.findFirst({where:{id,userId:user.id},select:{id:true,userId:true,evidenceKey:true}});
		if(!deposit)return NextResponse.json({error:'Crypto deposit not found.'},{status:404});
		if(!deposit.evidenceKey)return NextResponse.json({error:'No payment evidence is attached.'},{status:404});
		const encrypted=await createEncryptedPrivateFileResponse({area:'receipt',ownerId:deposit.userId,storageKey:deposit.evidenceKey,readerId:user.id});
		if(encrypted)return encrypted;
		return NextResponse.json({url:await createPrivateSignedUrl('receipt',deposit.userId,deposit.evidenceKey)},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		if(error instanceof PrivateFileEncryptionError)return NextResponse.json({error:error.message},{status:error.status});
		return NextResponse.json({error:'Evidence is unavailable.'},{status:503});
	}
}
