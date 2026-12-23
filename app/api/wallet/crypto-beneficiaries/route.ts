import {NextResponse} from 'next/server';
import {AccountMode,WithdrawalDestinationType} from '@prisma/client';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {rateLimit} from '@/lib/rate-limit';
import {decryptCryptoDepositBeneficiary,encryptCryptoDepositBeneficiary} from '@/lib/withdrawal-beneficiary';

const schema=z.object({
	label:z.string().trim().min(2).max(80),
	cryptocurrency:z.enum(['BTC','ETH','USDT','USDC']),
	network:z.string().trim().min(2).max(60),
	walletAddress:z.string().trim().min(20).max(512),
	memo:z.string().trim().max(128).optional(),
	preferred:z.boolean().default(false),
}).strict();

export async function GET(){
	try{
		const user=await requireUser();
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE'||account.accountMode!==AccountMode.REAL)return NextResponse.json({beneficiaries:[]},{headers:{'Cache-Control':'private, no-store'}});
		const rows=await db.withdrawalDestination.findMany({
			where:{userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY},
			orderBy:{updatedAt:'desc'},select:{id:true,nickname:true,ciphertext:true,iv:true,authTag:true,asset:true,network:true,maskedLabel:true,updatedAt:true},
		});
		const beneficiaries=rows.map(({ciphertext,iv,authTag,network,asset,...row})=>{
			const details=decryptCryptoDepositBeneficiary({ciphertext,iv,authTag});
			return {id:row.id,nickname:row.nickname,currency:details.cryptocurrency,network:details.network,maskedLabel:`${details.cryptocurrency} · ${details.walletAddress.slice(0,8)}…${details.walletAddress.slice(-6)}`,preferred:details.preferred===true};
		});
		return NextResponse.json({beneficiaries},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		return NextResponse.json({error:'Saved crypto beneficiaries are unavailable.'},{status:503});
	}
}

export async function POST(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE'||account.accountMode!==AccountMode.REAL)return NextResponse.json({error:'Crypto deposit beneficiaries are available in Real mode only.'},{status:403});
		rateLimit(`crypto-deposit-beneficiary:${user.id}`,10,60*60_000);
		const input=schema.parse(await request.json());
		const encrypted=encryptCryptoDepositBeneficiary(input);
		const beneficiary=await db.$transaction(async tx=>{
			if(input.preferred){
				const existing=await tx.withdrawalDestination.findMany({where:{userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY},select:{id:true,ciphertext:true,iv:true,authTag:true}});
				for(const row of existing){
					const details=decryptCryptoDepositBeneficiary(row);
					if(details.preferred)await tx.withdrawalDestination.update({where:{id:row.id},data:encryptCryptoDepositBeneficiary({...details,preferred:false})});
				}
			}
			const saved=await tx.withdrawalDestination.create({data:{
				userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY,
				nickname:input.label,countryCode:'XX',network:input.network,asset:input.cryptocurrency,
				maskedLabel:`${input.cryptocurrency} · ${input.walletAddress.slice(0,8)}…${input.walletAddress.slice(-6)}`,
				...encrypted,
			},select:{id:true,nickname:true,maskedLabel:true,updatedAt:true}});
			await tx.auditLog.create({data:{actorId:user.id,action:'CRYPTO_DEPOSIT_BENEFICIARY_SAVED',entity:'WITHDRAWAL_DESTINATION',entityId:saved.id,metadata:{cryptocurrency:input.cryptocurrency,network:input.network,walletAddressMasked:saved.maskedLabel,preferred:input.preferred}}});
			return saved;
		},{isolationLevel:'Serializable'});
		return NextResponse.json({beneficiary},{status:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		if(error instanceof ZodError)return NextResponse.json({error:'Check the crypto beneficiary label, asset, network and wallet address.'},{status:400});
		if(error instanceof Error&&error.message==='WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED')return NextResponse.json({error:'Secure beneficiary storage is not configured.'},{status:503});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many beneficiary changes. Try again later.'},{status:429});
		return NextResponse.json({error:'Unable to save the crypto beneficiary.'},{status:503});
	}
}
