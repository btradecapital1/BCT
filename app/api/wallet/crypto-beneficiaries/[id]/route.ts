import {NextResponse} from 'next/server';
import {AccountMode,WithdrawalDestinationType} from '@prisma/client';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {decryptCryptoDepositBeneficiary,encryptCryptoDepositBeneficiary} from '@/lib/withdrawal-beneficiary';
import {z,ZodError} from 'zod';

const schema=z.object({
	label:z.string().trim().min(2).max(80).optional(),
	cryptocurrency:z.enum(['BTC','ETH','USDT','USDC']).optional(),
	network:z.string().trim().min(2).max(60).optional(),
	walletAddress:z.string().trim().min(20).max(512).optional(),
	memo:z.string().trim().max(128).optional(),
	preferred:z.boolean().optional(),
}).strict().refine(value=>Object.keys(value).length>0);

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const user=await requireUser();
		const {id}=await params;
		const row=await db.withdrawalDestination.findFirst({where:{id,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY},select:{id:true,nickname:true,ciphertext:true,iv:true,authTag:true}});
		if(!row)return NextResponse.json({error:'Saved crypto beneficiary not found.'},{status:404});
		return NextResponse.json({beneficiary:{id:row.id,nickname:row.nickname,details:decryptCryptoDepositBeneficiary(row)}},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		return NextResponse.json({error:'Saved crypto beneficiary is unavailable.'},{status:503});
	}
}

export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		const {id}=await params;
		const input=schema.parse(await request.json());
		const saved=await db.$transaction(async tx=>{
			const row=await tx.withdrawalDestination.findFirst({where:{id,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY}});
			if(!row)throw new Error('CRYPTO_BENEFICIARY_NOT_FOUND');
			const details=decryptCryptoDepositBeneficiary(row);
			const next={...details,...input};
			if(input.preferred===true){
				const others=await tx.withdrawalDestination.findMany({where:{userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY,id:{not:id}},select:{id:true,ciphertext:true,iv:true,authTag:true}});
				for(const other of others){
					const otherDetails=decryptCryptoDepositBeneficiary(other);
					if(otherDetails.preferred)await tx.withdrawalDestination.update({where:{id:other.id},data:encryptCryptoDepositBeneficiary({...otherDetails,preferred:false})});
				}
			}
			const encrypted=encryptCryptoDepositBeneficiary(next);
			const updated=await tx.withdrawalDestination.update({where:{id},data:{nickname:next.label,countryCode:'XX',network:next.network,asset:next.cryptocurrency,maskedLabel:`${next.cryptocurrency} · ${next.walletAddress.slice(0,8)}…${next.walletAddress.slice(-6)}`,...encrypted},select:{id:true,nickname:true,maskedLabel:true,updatedAt:true}});
			await tx.auditLog.create({data:{actorId:user.id,action:'CRYPTO_DEPOSIT_BENEFICIARY_UPDATED',entity:'WITHDRAWAL_DESTINATION',entityId:id,metadata:{cryptocurrency:next.cryptocurrency,network:next.network,walletAddressMasked:updated.maskedLabel,preferred:next.preferred===true}}});
			return updated;
		},{isolationLevel:'Serializable'});
		return NextResponse.json({beneficiary:saved},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		if(error instanceof ZodError)return NextResponse.json({error:'Enter valid crypto beneficiary details.'},{status:400});
		if(error instanceof Error&&error.message==='CRYPTO_BENEFICIARY_NOT_FOUND')return NextResponse.json({error:'Saved crypto beneficiary not found.'},{status:404});
		return NextResponse.json({error:'Unable to update the crypto beneficiary.'},{status:503});
	}
}

export async function DELETE(request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		const {id}=await params;
		const removed=await db.$transaction(async tx=>{
			const result=await tx.withdrawalDestination.deleteMany({where:{id,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY}});
			if(result.count===1)await tx.auditLog.create({data:{actorId:user.id,action:'CRYPTO_DEPOSIT_BENEFICIARY_REMOVED',entity:'WITHDRAWAL_DESTINATION',entityId:id,metadata:{accountMode:AccountMode.REAL}}});
			return result;
		},{isolationLevel:'Serializable'});
		if(removed.count!==1)return NextResponse.json({error:'Saved crypto beneficiary not found.'},{status:404});
		return NextResponse.json({ok:true},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		return NextResponse.json({error:'Unable to remove the crypto beneficiary.'},{status:503});
	}
}
