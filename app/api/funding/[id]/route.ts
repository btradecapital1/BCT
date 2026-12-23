import {NextResponse} from 'next/server';
import {FundingStatus} from '@prisma/client';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {jsonSafe} from '@/lib/serializers';

export async function GET(_req:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const {id}=await params;
		const user=await requireUser();
		const currentUser=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,aureviaExchangeId:true}});
		if(!currentUser||currentUser.status!=='ACTIVE')return NextResponse.json({error:'Transaction not found.'},{status:404});
		const funding=await db.fundingRequest.findFirst({where:{id,userId:user.id,accountMode:currentUser.accountMode},include:{paymentMethod:{select:{name:true}},supportConversations:{where:{userId:user.id},select:{id:true,subject:true,status:true}},withdrawalDestination:{select:{nickname:true,countryCode:true,network:true,asset:true,maskedLabel:true}},withdrawalDestinationSnapshot:{select:{type:true,nickname:true,countryCode:true,network:true,asset:true,maskedLabel:true}}}});
		if(!funding)return NextResponse.json({error:'Transaction not found.'},{status:404});
		const auditEvents=await db.auditLog.findMany({where:{entity:'FUNDING',entityId:funding.id},select:{action:true,createdAt:true,metadata:true,actor:{select:{name:true,role:true}}},orderBy:{createdAt:'asc'}});
		const history=auditEvents.map(({action,createdAt,actor})=>({action,createdAt,actor}));
		const approval=auditEvents.filter(item=>item.action==='FUNDING_APPROVED'||item.action==='BTC_DEPOSIT_APPROVED'||item.action==='WITHDRAWAL_APPROVE').at(-1);
		const rejection=auditEvents.filter(item=>item.action==='FUNDING_REJECTED'||item.action==='WITHDRAWAL_REJECT'||item.action==='WITHDRAWAL_FAIL').at(-1);
		const rejectionMetadata=rejection?.metadata&&typeof rejection.metadata==='object'&&!Array.isArray(rejection.metadata)?rejection.metadata as Record<string,unknown>:{};
		const reviewReason=typeof rejectionMetadata.reviewReason==='string'?rejectionMetadata.reviewReason:null;
		const {receiptKey,withdrawalDestinationSnapshot,adminNote,...safeFunding}=funding;
		void adminNote;
		const status=approval&&(funding.status===FundingStatus.PENDING||funding.status===FundingStatus.PENDING_REVIEW)?FundingStatus.APPROVED:funding.status;
		return NextResponse.json(jsonSafe({transaction:{...safeFunding,status,reviewedAt:safeFunding.reviewedAt||approval?.createdAt||null,reviewReason:status===FundingStatus.REJECTED||status===FundingStatus.FAILED?reviewReason:null,aureviaExchangeId:currentUser.aureviaExchangeId,withdrawalDestination:withdrawalDestinationSnapshot||funding.withdrawalDestination,hasEvidence:!!receiptKey},history}),{headers:{'Cache-Control':'private, no-store'}});
	}catch{
		return NextResponse.json({error:'Unable to load this transaction.'},{status:400});
	}
}
