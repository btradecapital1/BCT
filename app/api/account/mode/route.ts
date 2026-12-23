import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {AccountMode,NotificationType,Prisma} from '@prisma/client';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {createNotification} from '@/lib/notifications';
import {DEMO_STARTING_BALANCE,initializePaperAccount} from '@/lib/ledger';

const schema=z.object({accountMode:z.nativeEnum(AccountMode)});

async function updateAccountMode(userId:string,accountMode:AccountMode){
	for(let attempt=0;attempt<3;attempt++){
		try{
			return await db.$transaction(async tx=>{
				const current=await tx.user.findUniqueOrThrow({where:{id:userId},select:{accountMode:true,status:true,role:true,accountRestricted:true,kycStatus:true}});
				if(current.status!=='ACTIVE'||current.role!=='USER')throw new Error('ACCOUNT_UNAVAILABLE');
				if(accountMode===AccountMode.REAL&&(current.accountRestricted||current.kycStatus!== 'APPROVED'))throw new Error('REAL_ACCOUNT_NOT_ELIGIBLE');
				const paperAccountInitialized=await initializePaperAccount(tx,userId,accountMode);
				const changed=await tx.user.update({where:{id:userId},data:{accountMode},select:{accountMode:true,updatedAt:true}});
				if(current.accountMode!==accountMode||paperAccountInitialized){
					await tx.auditLog.create({data:{actorId:userId,action:current.accountMode===accountMode?`${accountMode}_PAPER_ACCOUNT_INITIALIZED`:'ACCOUNT_MODE_CHANGED',entity:current.accountMode===accountMode?'LEDGER_ACCOUNT':'USER',entityId:userId,metadata:{from:current.accountMode,to:accountMode,paperAccountInitialized}}});
					await createNotification(tx,{userId,type:NotificationType.ACCOUNT,title:paperAccountInitialized?'Demo account initialized':'Account mode changed',message:paperAccountInitialized?`Your separate Demo account received ${DEMO_STARTING_BALANCE.toFixed(2)} virtual USD. Your Real account starts at 0.00 USD and receives no opening credit. No funds were transferred between modes.`:`Your active account mode is now ${accountMode==='REAL'?'REAL':'DEMO'}. Real funds are credited only through authorized internal funding operations. Balances and activity remain separate by mode.`,dedupeKey:`account-mode:${userId}:${changed.updatedAt.toISOString()}`,actionUrl:'/dashboard'});
				}
				return {accountMode:changed.accountMode,paperAccountInitialized};
			},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});
		}catch(error){
			if(!(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2034')||attempt===2)throw error;
		}
	}
	throw new Error('ACCOUNT_MODE_UPDATE_RETRIES_EXHAUSTED');
}

export async function PATCH(req:Request){
	try{
		const user=await requireUser();
		const {accountMode}=schema.parse(await req.json());
		const updated=await updateAccountMode(user.id,accountMode);
		return NextResponse.json(updated);
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Select a valid account mode.'},{status:400});
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof Error&&error.message==='ACCOUNT_UNAVAILABLE')return NextResponse.json({error:'This account is unavailable.'},{status:403});
		if(error instanceof Error&&error.message==='REAL_ACCOUNT_NOT_ELIGIBLE')return NextResponse.json({error:'REAL mode requires an approved identity verification and no account restriction.'},{status:403});
		if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2034')return NextResponse.json({error:'The account changed while switching modes. Retry the request.'},{status:409});
		console.error('Account mode update failed.',error&&typeof error==='object'&&'code'in error?String(error.code):error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to update account mode.'},{status:503});
	}
}
