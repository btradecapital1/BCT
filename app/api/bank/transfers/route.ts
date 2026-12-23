import {AccountMode,BankAccountStatus,NotificationType,Prisma,UserStatus} from '@prisma/client';
import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {balance,postDoubleEntry} from '@/lib/ledger';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {ensureBankAccount,ensureBankLedger} from '@/lib/platform-bank';
import {createNotification} from '@/lib/notifications';
import {jsonSafe} from '@/lib/serializers';

const accountIdentifierSchema=z.string().trim().regex(/^AVR-[A-F0-9]{20}$/i);
const transferSchema=z.object({
	recipientAccountIdentifier:accountIdentifierSchema,
	amount:z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/),
	idempotencyKey:z.string().uuid(),
}).strict();

async function assertRemoteCustomer(userId:string,tx:Prisma.TransactionClient){
	const profile=await tx.user.findUnique({where:{id:userId},select:{accountMode:true,status:true,role:true,accountRestricted:true}});
	if(!profile||profile.status!==UserStatus.ACTIVE||profile.role!=='USER')throw new Error('ACCOUNT_UNAVAILABLE');
	if(profile.accountMode!==AccountMode.REAL)throw new Error('REMOTE_MODE_REQUIRED');
	if(profile.accountRestricted)throw new Error('ACCOUNT_RESTRICTED');
	return profile;
}

export async function GET(request:Request){
	try{
		const user=await requireUser();
		await distributedRateLimit(`bank-recipient-lookup:${user.id}`,30,60_000);
		const parsed=accountIdentifierSchema.safeParse(new URL(request.url).searchParams.get('accountIdentifier')||'');
		if(!parsed.success)return NextResponse.json({error:'Enter a valid BtradeCapital Bank account number.'},{status:400});
		const recipient=await db.$transaction(async tx=>{
			await assertRemoteCustomer(user.id,tx);
			const senderAccount=await ensureBankAccount(tx,user.id);
			if(senderAccount.status!==BankAccountStatus.ACTIVE)throw new Error(senderAccount.status===BankAccountStatus.FROZEN?'BANK_ACCOUNT_FROZEN':'BANK_ACCOUNT_CLOSED');
			const account=await tx.bankAccount.findUnique({
				where:{accountIdentifier:parsed.data.toUpperCase()},
				include:{user:{select:{id:true,name:true,role:true,status:true,accountMode:true,accountRestricted:true}}},
			});
			if(!account||account.userId===user.id||account.status!==BankAccountStatus.ACTIVE
				||account.user.role!=='USER'||account.user.status!==UserStatus.ACTIVE
				||account.user.accountMode!==AccountMode.REAL||account.user.accountRestricted){
				throw new Error('RECIPIENT_UNAVAILABLE');
			}
			return {accountIdentifier:account.accountIdentifier,recipientName:account.user.name};
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
		return NextResponse.json({recipient},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus});
		if(error instanceof Error&&error.message==='REMOTE_MODE_REQUIRED')return NextResponse.json({error:'Bank transfers are available in Real mode only.'},{status:403});
		if(error instanceof Error&&['ACCOUNT_UNAVAILABLE','ACCOUNT_RESTRICTED','BANK_ACCOUNT_FROZEN','BANK_ACCOUNT_CLOSED'].includes(error.message))return NextResponse.json({error:'This account is not eligible for bank transfers.'},{status:403});
		if(error instanceof Error&&error.message==='RECIPIENT_UNAVAILABLE')return NextResponse.json({error:'The BtradeCapital Bank recipient could not be verified.'},{status:404});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many recipient lookups. Try again later.'},{status:429});
		console.error('Bank recipient lookup failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to verify that BtradeCapital Bank recipient.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}

export async function POST(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		await distributedRateLimit(`bank-transfer:${user.id}`,10,60_000);
		const input=transferSchema.parse(await request.json());
		const amount=new Prisma.Decimal(input.amount);
		if(amount.lt('0.01'))return NextResponse.json({error:'Enter an amount of at least 0.01 USD.'},{status:400});
		const reference=`BANK:TRANSFER:${user.id}:${input.idempotencyKey}`;
		const result=await db.$transaction(async tx=>{
			await assertRemoteCustomer(user.id,tx);
			const senderAccount=await ensureBankAccount(tx,user.id);
			if(senderAccount.status!==BankAccountStatus.ACTIVE)throw new Error(senderAccount.status===BankAccountStatus.FROZEN?'BANK_ACCOUNT_FROZEN':'BANK_ACCOUNT_CLOSED');
			const recipientAccount=await tx.bankAccount.findUnique({
				where:{accountIdentifier:input.recipientAccountIdentifier.toUpperCase()},
				include:{user:{select:{id:true,name:true,role:true,status:true,accountMode:true,accountRestricted:true}}},
			});
			if(!recipientAccount||recipientAccount.userId===user.id||recipientAccount.status!==BankAccountStatus.ACTIVE
				||recipientAccount.user.role!=='USER'||recipientAccount.user.status!==UserStatus.ACTIVE
				||recipientAccount.user.accountMode!==AccountMode.REAL||recipientAccount.user.accountRestricted){
				throw new Error('RECIPIENT_UNAVAILABLE');
			}
			const [senderLedger,recipientLedger]=await Promise.all([
				ensureBankLedger(tx,user.id,'USD'),
				ensureBankLedger(tx,recipientAccount.userId,'USD'),
			]);
			for(const accountId of [senderLedger.id,recipientLedger.id].sort()){
				await tx.$queryRaw`SELECT "id" FROM "LedgerAccount" WHERE "id" = ${accountId} FOR UPDATE`;
			}
			const prior=await tx.ledgerTransaction.findUnique({where:{reference},include:{entries:true}});
			if(prior){
				if(prior.accountMode!==AccountMode.REAL||prior.entries.length!==2
					||!prior.entries.some(entry=>entry.accountId===senderLedger.id&&entry.type==='DEBIT'&&entry.amount.eq(amount))
					||!prior.entries.some(entry=>entry.accountId===recipientLedger.id&&entry.type==='CREDIT'&&entry.amount.eq(amount))){
					throw new Error('IDEMPOTENCY_KEY_REUSED');
				}
				return {transactionId:prior.id,reference,amount,senderBalance:await balance(tx,senderLedger.id,'USD'),replayed:true};
			}
			const senderBalance=await balance(tx,senderLedger.id,'USD');
			if(senderBalance.lt(amount))throw new Error('INSUFFICIENT_BANK_BALANCE');
			await postDoubleEntry(tx,{
				reference,
				description:`Internal BtradeCapital Bank transfer to ${recipientAccount.accountIdentifier}`,
				debitAccountId:senderLedger.id,
				creditAccountId:recipientLedger.id,
				amount,
			});
			const transaction=await tx.ledgerTransaction.findUniqueOrThrow({where:{reference},select:{id:true}});
			const newSenderBalance=await balance(tx,senderLedger.id,'USD');
			await tx.auditLog.create({data:{
				actorId:user.id,
				action:'BANK_TO_BANK_TRANSFER',
				entity:'LEDGER_TRANSACTION',
				entityId:transaction.id,
				metadata:{reference,amount:amount.toFixed(2),currency:'USD',senderUserId:user.id,recipientUserId:recipientAccount.userId,senderAccountId:senderLedger.id,recipientAccountId:recipientLedger.id,internalTransfer:true},
			}});
			await Promise.all([
				createNotification(tx,{
					userId:user.id,type:NotificationType.ACCOUNT,title:'BtradeCapital Bank transfer sent',
					message:`${amount.toFixed(2)} USD was sent to ${recipientAccount.user.name}. Reference: ${reference}.`,
					dedupeKey:`${reference}:sender`,relatedEntity:'LEDGER_TRANSACTION',relatedId:transaction.id,actionUrl:'/bank',
				}),
				createNotification(tx,{
					userId:recipientAccount.userId,type:NotificationType.ACCOUNT,title:'BtradeCapital Bank transfer received',
					message:`${amount.toFixed(2)} USD was received from an BtradeCapital Bank account. Reference: ${reference}.`,
					dedupeKey:`${reference}:recipient`,relatedEntity:'LEDGER_TRANSACTION',relatedId:transaction.id,actionUrl:'/bank',
				}),
			]);
			return {transactionId:transaction.id,reference,amount,senderBalance:newSenderBalance,replayed:false};
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});
		return NextResponse.json(jsonSafe(result),{status:result.replayed?200:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus});
		if(error instanceof ZodError)return NextResponse.json({error:'Enter a valid BtradeCapital account number, amount, and request key.'},{status:400});
		if(error instanceof Error&&error.message==='REMOTE_MODE_REQUIRED')return NextResponse.json({error:'Bank transfers are available in Real mode only.'},{status:403});
		if(error instanceof Error&&['ACCOUNT_UNAVAILABLE','ACCOUNT_RESTRICTED','BANK_ACCOUNT_FROZEN','BANK_ACCOUNT_CLOSED'].includes(error.message))return NextResponse.json({error:'This account is not eligible for bank transfers.'},{status:403});
		if(error instanceof Error&&error.message==='RECIPIENT_UNAVAILABLE')return NextResponse.json({error:'The BtradeCapital Bank recipient could not be verified.'},{status:404});
		if(error instanceof Error&&error.message==='INSUFFICIENT_BANK_BALANCE')return NextResponse.json({error:'Insufficient available BtradeCapital Bank balance.'},{status:409});
		if(error instanceof Error&&error.message==='IDEMPOTENCY_KEY_REUSED')return NextResponse.json({error:'This request key has already been used for a different transfer.'},{status:409});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many bank transfer requests. Try again later.'},{status:429});
		if(error&&typeof error==='object'&&'code'in error&&['P2002','P2034'].includes(String(error.code)))return NextResponse.json({error:'The account changed during this transfer. Retry with the same request key.'},{status:409});
		console.error('Bank-to-bank transfer failed.',error&&typeof error==='object'&&'code'in error?String(error.code):error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to complete the BtradeCapital Bank transfer.'},{status:503});
	}
}
