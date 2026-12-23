import {NextResponse} from 'next/server';
import {AccountMode,WithdrawalDestinationType} from '@prisma/client';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {rateLimit} from '@/lib/rate-limit';
import {decryptWithdrawalBeneficiary,encryptWithdrawalBeneficiary,isValidIban,maskWithdrawalAccountNumber,normalizeIban,type WithdrawalBeneficiaryDetails} from '@/lib/withdrawal-beneficiary';

const schema=z.object({
	fullName:z.string().trim().min(2).max(120),
	bankName:z.string().trim().min(2).max(120),
	accountNumber:z.string().trim().max(34).optional(),
	countryCode:z.string().trim().regex(/^[A-Za-z]{2}$/).transform(value=>value.toUpperCase()),
	currency:z.string().trim().regex(/^[A-Za-z]{3}$/).transform(value=>value.toUpperCase()).default('USD'),
	accountType:z.enum(['PERSONAL','BUSINESS','SAVINGS','CURRENT','INTERNATIONAL','OTHER']).default('PERSONAL'),
	bankCode:z.string().trim().max(32).optional(),
	routingCode:z.string().trim().max(32).optional(),
	swiftBic:z.string().trim().max(11).transform(value=>value.toUpperCase()).optional(),
	iban:z.string().trim().max(34).optional(),
	branchName:z.string().trim().max(120).optional(),
	beneficiaryAddress:z.string().trim().max(300).optional(),
	nickname:z.string().trim().min(2).max(80).optional(),
	description:z.string().trim().max(120).optional(),
	preferred:z.boolean().default(false),
}).strict().superRefine((value,context)=>{
	if(!value.accountNumber&&!value.iban)context.addIssue({code:'custom',path:['accountNumber'],message:'Enter an account number or IBAN.'});
	if(value.accountNumber&&!/^[A-Za-z0-9 -]{6,34}$/.test(value.accountNumber))context.addIssue({code:'custom',path:['accountNumber'],message:'Enter a valid account or destination identifier.'});
	if(value.iban&&!isValidIban(value.iban))context.addIssue({code:'custom',path:['iban'],message:'Enter a valid IBAN.'});
	if(value.swiftBic&&!/^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/.test(value.swiftBic))context.addIssue({code:'custom',path:['swiftBic'],message:'Enter a valid SWIFT/BIC code.'});
	if(value.bankCode&&!/^[A-Za-z0-9 -]{1,32}$/.test(value.bankCode))context.addIssue({code:'custom',path:['bankCode'],message:'Enter a valid bank code.'});
	if(value.routingCode&&!/^[A-Za-z0-9 -]{1,32}$/.test(value.routingCode))context.addIssue({code:'custom',path:['routingCode'],message:'Enter a valid routing or sort code.'});
});

export async function GET(){
	try{
		const user=await requireUser();
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE')return NextResponse.json({error:'Account is unavailable.'},{status:403});
		if(account.accountMode!==AccountMode.REAL)return NextResponse.json({beneficiaries:[]},{headers:{'Cache-Control':'private, no-store'}});
		const beneficiaries=await db.withdrawalDestination.findMany({
			where:{userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER},
			orderBy:{updatedAt:'desc'},
			select:{id:true,nickname:true,countryCode:true,maskedLabel:true,ciphertext:true,iv:true,authTag:true,updatedAt:true},
		});
		return NextResponse.json({beneficiaries:beneficiaries.map(({ciphertext,iv,authTag,...beneficiary})=>{
			const details=decryptWithdrawalBeneficiary({ciphertext,iv,authTag});
			return {...beneficiary,accountType:details.accountType,currency:details.currency,preferred:details.preferred===true};
		})},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		console.error('Unable to load encrypted withdrawal beneficiaries.');
		return NextResponse.json({error:'Saved withdrawal beneficiaries are unavailable.'},{status:503});
	}
}

export async function POST(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE')return NextResponse.json({error:'Account is unavailable.'},{status:403});
		if(account.accountMode!==AccountMode.REAL)return NextResponse.json({error:'Withdrawal beneficiaries are available in Real mode only.'},{status:403});
		rateLimit(`withdrawal-beneficiary:${user.id}`,10,60*60_000);
		const input=schema.parse(await request.json());
		const iban=input.iban?normalizeIban(input.iban):undefined;
		const accountNumber=(input.accountNumber||iban||'').replace(/[ -]/g,'');
		const details:WithdrawalBeneficiaryDetails={
			fullName:input.fullName,bankName:input.bankName,accountNumber,countryCode:input.countryCode,currency:input.currency,
			accountType:input.accountType,bankCode:input.bankCode,routingCode:input.routingCode,swiftBic:input.swiftBic,
			iban,branchName:input.branchName,beneficiaryAddress:input.beneficiaryAddress,
			description:input.description,preferred:input.preferred,
		};
		const encrypted=encryptWithdrawalBeneficiary(details);
		const nickname=input.nickname||input.fullName;
		const created=await db.$transaction(async tx=>{
			const current=await tx.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
			if(!current||current.status!=='ACTIVE'||current.accountMode!==AccountMode.REAL)throw new Error('ACCOUNT_MODE_CHANGED');
			if(input.preferred){
				const otherDestinations=await tx.withdrawalDestination.findMany({where:{userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER},select:{id:true,ciphertext:true,iv:true,authTag:true}});
				for(const destination of otherDestinations){
					if(decryptWithdrawalBeneficiary(destination).preferred){
						const otherEncrypted=encryptWithdrawalBeneficiary({...decryptWithdrawalBeneficiary(destination),preferred:false});
						await tx.withdrawalDestination.update({where:{id:destination.id},data:otherEncrypted});
					}
				}
			}
			const beneficiary=await tx.withdrawalDestination.create({data:{
				userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER,
				nickname,countryCode:input.countryCode,maskedLabel:`${input.bankName} · ${maskWithdrawalAccountNumber(accountNumber)}`,
				...encrypted,
			},select:{id:true,nickname:true,countryCode:true,maskedLabel:true,updatedAt:true}});
			await tx.auditLog.create({data:{actorId:user.id,action:'WITHDRAWAL_BENEFICIARY_SAVED',entity:'WITHDRAWAL_DESTINATION',entityId:beneficiary.id,metadata:{countryCode:input.countryCode,currency:input.currency,bankName:input.bankName,accountType:input.accountType,accountNumberMasked:maskWithdrawalAccountNumber(accountNumber),preferred:input.preferred}}});
			return beneficiary;
		},{isolationLevel:'Serializable'});
		return NextResponse.json({beneficiary:created},{status:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		if(error instanceof ZodError)return NextResponse.json({error:'Check the beneficiary, destination identifier, country, currency and applicable bank codes.'},{status:400});
		if(error instanceof Error&&error.message==='WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED')return NextResponse.json({error:'Secure beneficiary storage is not configured.'},{status:503});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many beneficiary changes. Try again later.'},{status:429});
		if(error instanceof Error&&error.message==='ACCOUNT_MODE_CHANGED')return NextResponse.json({error:'Your account mode changed. Refresh and try again.'},{status:409});
		console.error('Unable to save encrypted withdrawal beneficiary.');
		return NextResponse.json({error:'Unable to save the beneficiary.'},{status:503});
	}
}
