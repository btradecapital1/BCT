import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {AccountMode,WithdrawalDestinationType} from '@prisma/client';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {rateLimit} from '@/lib/rate-limit';
import {decryptWithdrawalBeneficiary,encryptWithdrawalBeneficiary,isValidIban,maskWithdrawalAccountNumber,normalizeIban,type WithdrawalBeneficiaryDetails} from '@/lib/withdrawal-beneficiary';

const updateSchema=z.object({
	nickname:z.string().trim().min(2).max(80).optional(),
	fullName:z.string().trim().min(2).max(120).optional(),
	bankName:z.string().trim().min(2).max(120).optional(),
	accountNumber:z.string().trim().max(34).optional(),
	countryCode:z.string().trim().regex(/^[A-Za-z]{2}$/).transform(value=>value.toUpperCase()).optional(),
	currency:z.string().trim().regex(/^[A-Za-z]{3}$/).transform(value=>value.toUpperCase()).optional(),
	accountType:z.enum(['PERSONAL','BUSINESS','SAVINGS','CURRENT','INTERNATIONAL','OTHER']).optional(),
	bankCode:z.string().trim().max(32).optional(),
	routingCode:z.string().trim().max(32).optional(),
	swiftBic:z.string().trim().max(11).transform(value=>value.toUpperCase()).optional(),
	iban:z.string().trim().max(34).optional(),
	branchName:z.string().trim().max(120).optional(),
	beneficiaryAddress:z.string().trim().max(300).optional(),
	description:z.string().trim().max(120).optional(),
	preferred:z.boolean().optional(),
}).strict().refine(value=>Object.keys(value).length>0);

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const user=await requireUser();
		const {id}=await params;
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE'||account.accountMode!==AccountMode.REAL)return NextResponse.json({error:'Withdrawal beneficiaries are unavailable.'},{status:403});
		const destination=await db.withdrawalDestination.findFirst({where:{id,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER},select:{id:true,nickname:true,countryCode:true,maskedLabel:true,ciphertext:true,iv:true,authTag:true}});
		if(!destination)return NextResponse.json({error:'Saved beneficiary not found.'},{status:404});
		const {ciphertext,iv,authTag,...safeDestination}=destination;
		return NextResponse.json({beneficiary:{...safeDestination,details:decryptWithdrawalBeneficiary({ciphertext,iv,authTag})}},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		if(error instanceof Error&&error.message==='WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED')return NextResponse.json({error:'Secure beneficiary storage is not configured.'},{status:503});
		console.error('Unable to load beneficiary details for editing.');
		return NextResponse.json({error:'Saved beneficiary details are unavailable.'},{status:503});
	}
}

export async function DELETE(request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		const {id}=await params;
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE'||account.accountMode!==AccountMode.REAL)return NextResponse.json({error:'Withdrawal beneficiaries are unavailable.'},{status:403});
		const removed=await db.$transaction(async tx=>{
			const result=await tx.withdrawalDestination.deleteMany({where:{id,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER}});
			if(result.count===1)await tx.auditLog.create({data:{actorId:user.id,action:'WITHDRAWAL_BENEFICIARY_REMOVED',entity:'WITHDRAWAL_DESTINATION',entityId:id,metadata:{accountMode:AccountMode.REAL}}});
			return result;
		},{isolationLevel:'Serializable'});
		if(removed.count!==1)return NextResponse.json({error:'Saved beneficiary not found.'},{status:404});
		return NextResponse.json({ok:true},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		console.error('Unable to remove withdrawal beneficiary.');
		return NextResponse.json({error:'Unable to remove the beneficiary.'},{status:503});
	}
}

export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		const {id}=await params;
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE'||account.accountMode!==AccountMode.REAL)return NextResponse.json({error:'Withdrawal beneficiaries are unavailable.'},{status:403});
		rateLimit(`withdrawal-beneficiary:${user.id}`,10,60*60_000);
		const input=updateSchema.parse(await request.json());
		const updated=await db.$transaction(async tx=>{
			const current=await tx.withdrawalDestination.findFirst({where:{id,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER}});
			if(!current)throw new Error('WITHDRAWAL_BENEFICIARY_NOT_FOUND');
			const details=decryptWithdrawalBeneficiary(current);
			const iban=input.iban!==undefined?normalizeIban(input.iban):details.iban;
			const accountNumber=input.accountNumber!==undefined?input.accountNumber.replace(/[ -]/g,''):input.iban!==undefined?iban||'':details.accountNumber;
			if(!accountNumber&&!iban)throw new Error('WITHDRAWAL_BENEFICIARY_IDENTIFIER_REQUIRED');
			if(accountNumber&&!/^[A-Za-z0-9]{6,34}$/.test(accountNumber))throw new Error('WITHDRAWAL_BENEFICIARY_IDENTIFIER_INVALID');
			if(iban&&!isValidIban(iban))throw new Error('WITHDRAWAL_BENEFICIARY_IBAN_INVALID');
			const swiftBic=input.swiftBic??details.swiftBic;
			if(swiftBic&&!/^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/.test(swiftBic))throw new Error('WITHDRAWAL_BENEFICIARY_SWIFT_INVALID');
			const next:WithdrawalBeneficiaryDetails={
				...details,
				...input,
				accountNumber,
				...(iban?{iban}:{}),
				...(swiftBic?{swiftBic}:{}),
			};
			if(input.preferred===true){
				const others=await tx.withdrawalDestination.findMany({where:{userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER,id:{not:id}},select:{id:true,ciphertext:true,iv:true,authTag:true}});
				for(const other of others){
					const otherDetails=decryptWithdrawalBeneficiary(other);
					if(otherDetails.preferred)await tx.withdrawalDestination.update({where:{id:other.id},data:encryptWithdrawalBeneficiary({...otherDetails,preferred:false})});
				}
			}
			const encrypted=encryptWithdrawalBeneficiary(next);
			const nickname=input.nickname||details.description||details.fullName;
			const saved=await tx.withdrawalDestination.update({where:{id},data:{
				nickname,countryCode:next.countryCode,
				maskedLabel:`${next.bankName} · ${maskWithdrawalAccountNumber(accountNumber)}`,
				...encrypted,
			},select:{id:true,nickname:true,countryCode:true,maskedLabel:true,updatedAt:true}});
			await tx.auditLog.create({data:{actorId:user.id,action:'WITHDRAWAL_BENEFICIARY_UPDATED',entity:'WITHDRAWAL_DESTINATION',entityId:id,metadata:{countryCode:next.countryCode,currency:next.currency,accountType:next.accountType,accountNumberMasked:maskWithdrawalAccountNumber(accountNumber),preferred:next.preferred===true}}});
			return saved;
		},{isolationLevel:'Serializable'});
		return NextResponse.json({beneficiary:updated},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		if(error instanceof ZodError)return NextResponse.json({error:'Enter valid beneficiary details to update.'},{status:400});
		if(error instanceof Error&&error.message==='WITHDRAWAL_BENEFICIARY_NOT_FOUND')return NextResponse.json({error:'Saved beneficiary not found.'},{status:404});
		if(error instanceof Error&&error.message==='WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED')return NextResponse.json({error:'Secure beneficiary storage is not configured.'},{status:503});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many beneficiary changes. Try again later.'},{status:429});
		if(error instanceof Error&&error.message.startsWith('WITHDRAWAL_BENEFICIARY_'))return NextResponse.json({error:error.message.replaceAll('_',' ').toLowerCase()},{status:400});
		console.error('Unable to update encrypted withdrawal beneficiary.');
		return NextResponse.json({error:'Unable to update the beneficiary.'},{status:503});
	}
}
