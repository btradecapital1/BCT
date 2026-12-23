import {NextResponse} from 'next/server';
import {FundingStatus,NotificationType} from '@prisma/client';
import {z,ZodError} from 'zod';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {createNotification} from '@/lib/notifications';

const schema=z.object({
	confirmation:z.literal('CANCEL'),
	note:z.string().trim().min(3).max(500).optional(),
}).strict();
const pendingStatuses:FundingStatus[]=[FundingStatus.PENDING,FundingStatus.PENDING_REVIEW];

export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const admin=await requireAdmin();
		const {id}=await params;
		const input=schema.parse(await request.json());
		const result=await db.$transaction(async tx=>{
			const current=await tx.fundingRequest.findUnique({
				where:{id},
				select:{id:true,userId:true,type:true,accountMode:true,currency:true,amount:true,status:true},
			});
			if(!current)throw new Error('FUNDING_REQUEST_NOT_FOUND');
			if(!pendingStatuses.includes(current.status))throw new Error('FUNDING_REQUEST_NOT_CANCELLABLE');
			const changed=await tx.fundingRequest.updateMany({
				where:{id:current.id,status:{in:pendingStatuses}},
				data:{
					status:FundingStatus.CANCELLED,
					reviewedAt:new Date(),
					adminNote:input.note||'Cancelled by the administrator from funding records.',
				},
			});
			if(changed.count!==1)throw new Error('FUNDING_REQUEST_NOT_CANCELLABLE');
			const updated=await tx.fundingRequest.findUniqueOrThrow({where:{id:current.id}});
			await tx.auditLog.create({data:{
				actorId:admin.id,
				action:'ADMIN_FUNDING_REQUEST_CANCELLED',
				entity:'FUNDING',
				entityId:current.id,
				metadata:{
					userId:current.userId,type:current.type,accountMode:current.accountMode,currency:current.currency,
					amount:current.amount.toString(),oldStatus:current.status,newStatus:FundingStatus.CANCELLED,
					reason:input.note||null,financialRecordRetained:true,
				},
			}});
			await createNotification(tx,{
				userId:current.userId,
				type:current.type==='DEPOSIT'?NotificationType.DEPOSIT:NotificationType.WITHDRAWAL,
				title:`${current.accountMode==='REAL'?'REAL':'DEMO'} ${current.type.toLowerCase()} request cancelled`,
				message:`Your pending internal ${current.type.toLowerCase()} request was cancelled by an administrator. The financial record and submitted evidence remain on file; no ledger balance was changed.`,
				dedupeKey:`funding:${current.id}:admin-cancelled`,
				relatedEntity:'FUNDING',
				relatedId:current.id,
				actionUrl:`/wallet/transactions/${current.id}`,
			});
			return updated;
		});
		return NextResponse.json({cancelled:true,recordRetained:true,status:result.status},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof ZodError)return NextResponse.json({error:'Confirm cancellation of this pending request.'},{status:400});
		if(error instanceof Error&&error.message==='FUNDING_REQUEST_NOT_FOUND')return NextResponse.json({error:'Funding request not found.'},{status:404});
		if(error instanceof Error&&error.message==='FUNDING_REQUEST_NOT_CANCELLABLE')return NextResponse.json({error:'Only pending requests can be cancelled; completed financial records are retained.'},{status:409});
		console.error('Funding request cancellation failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to cancel this funding request.'},{status:503});
	}
}
