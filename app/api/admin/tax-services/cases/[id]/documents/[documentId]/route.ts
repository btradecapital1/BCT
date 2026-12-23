import {NextResponse} from 'next/server';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {createPrivateSignedUrl,PrivateStorageError} from '@/lib/private-storage';
import {createEncryptedPrivateFileResponse,PrivateFileEncryptionError} from '@/lib/private-file-server';

export async function GET(_request:Request,{params}:{params:Promise<{id:string;documentId:string}>}){
	try{
		const {id,documentId}=await params;
		const admin=await requireAdmin();
		const document=await db.taxCaseDocument.findFirst({
			where:{id:documentId,caseId:id,deletedAt:null},
			select:{userId:true,storageKey:true},
		});
		if(!document)return NextResponse.json({error:'Document not found.'},{status:404});
		await db.auditLog.create({data:{
			actorId:admin.id,action:'TAX_DOCUMENT_VIEWED',entity:'TAX_CASE',entityId:id,
			metadata:{documentId},
		}});
		const encrypted=await createEncryptedPrivateFileResponse({
			area:'tax',ownerId:document.userId,storageKey:document.storageKey,readerId:admin.id,
		});
		if(encrypted)return encrypted;
		return NextResponse.json({url:await createPrivateSignedUrl('tax',document.userId,document.storageKey,120)},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		if(error instanceof PrivateFileEncryptionError)return NextResponse.json({error:error.message},{status:error.status});
		return NextResponse.json({error:'Document is unavailable.'},{status:503});
	}
}
