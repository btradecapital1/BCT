import {AccountMode,NotificationType,Prisma,UserStatus} from '@prisma/client';
import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {balance,ensureUserLedger,postDoubleEntry} from '@/lib/ledger';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {assertBankAccountActive,ensureBankAccount,ensureBankLedger} from '@/lib/platform-bank';
import {getRealWithdrawableBalance} from '@/lib/real-withdrawals';
import {createNotification} from '@/lib/notifications';
import {jsonSafe} from '@/lib/serializers';

const schema=z.object({
	amount:z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/),
	idempotencyKey:z.string().uuid(),
}).strict();

export async function POST(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		await distributedRateLimit(`bank-funding:${user.id}`,10,60_000);
		const input=schema.parse(await request.json());
		const amount=new Prisma.Decimal(input.amount);
		if(amount.lt('0.01'))return NextResponse.json({error:'Enter an amount of at least 0.01 USD.'},{status:400});
		const reference=`BANK:FUND:${user.id}:${input.idempotencyKey}`;
		const result=await db.$transaction(async tx=>{
			const profile=await tx.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,role:true,accountRestricted:true}});
			if(!profile||profile.status!==UserStatus.ACTIVE||profile.role!=='USER')throw new Error('ACCOUNT_UNAVAILABLE');
			if(profile.accountMode!==AccountMode.REAL)throw new Error('REMOTE_MODE_REQUIRED');
			if(profile.accountRestricted)throw new Error('ACCOUNT_RESTRICTED');
			await ensureBankAccount(tx,user.id);
			await assertBankAccountActive(tx,user.id);
			const [wallet,bank]=await Promise.all([
				ensureUserLedger(tx,user.id,AccountMode.REAL,'USD'),
				ensureBankLedger(tx,user.id,'USD'),
			]);
			for(const accountId of [wallet.id,bank.id].sort()){
				await tx.$queryRaw`SELECT "id" FROM "LedgerAccount" WHERE "id" = ${accountId} FOR UPDATE`;
			}
			const prior=await tx.ledgerTransaction.findUnique({where:{reference},include:{entries:true}});
			if(prior){
				if(prior.accountMode!==AccountMode.REAL||prior.entries.length!==2
					||!prior.entries.some(entry=>entry.accountId===wallet.id&&entry.type==='DEBIT'&&entry.amount.eq(amount))
					||!prior.entries.some(entry=>entry.accountId===bank.id&&entry.type==='CREDIT'&&entry.amount.eq(amount))){
					throw new Error('IDEMPOTENCY_KEY_REUSED');
				}
				const [walletBalance,bankBalance]=await Promise.all([balance(tx,wallet.id,'USD'),balance(tx,bank.id,'USD')]);
				return {transactionId:prior.id,reference,amount,walletBalance,bankBalance,replayed:true};
			}
			const walletBalance=await balance(tx,wallet.id,'USD');
			const walletAvailable=await getRealWithdrawableBalance(tx,user.id,walletBalance);
			if(walletAvailable.lt(amount))throw new Error('INSUFFICIENT_WALLET_BALANCE');
			await postDoubleEntry(tx,{
				reference,
				description:'Internal transfer from BtradeCapital Wallet to BtradeCapital Bank',
				debitAccountId:wallet.id,
				creditAccountId:bank.id,
				amount,
			});
			const transaction=await tx.ledgerTransaction.findUniqueOrThrow({where:{reference},select:{id:true}});
			const [newWalletBalance,newBankBalance]=await Promise.all([balance(tx,wallet.id,'USD'),balance(tx,bank.id,'USD')]);
			await tx.auditLog.create({data:{
				actorId:user.id,
				action:'BANK_FUNDED_FROM_WALLET',
				entity:'LEDGER_TRANSACTION',
				entityId:transaction.id,
				metadata:{reference,amount:amount.toFixed(2),currency:'USD',sourceAccountId:wallet.id,destinationAccountId:bank.id,internalTransfer:true},
			}});
			await createNotification(tx,{
				userId:user.id,
				type:NotificationType.ACCOUNT,
				title:'BtradeCapital Bank funded',
				message:`${amount.toFixed(2)} USD was transferred from your BtradeCapital Wallet to BtradeCapital Bank. Reference: ${reference}.`,
				dedupeKey:`${reference}:notification`,
				relatedEntity:'LEDGER_TRANSACTION',
				relatedId:transaction.id,
				actionUrl:'/bank',
			});
			return {transactionId:transaction.id,reference,amount,walletBalance:newWalletBalance,bankBalance:newBankBalance,replayed:false};
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});
		return NextResponse.json(jsonSafe(result),{status:result.replayed?200:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus});
		if(error instanceof ZodError)return NextResponse.json({error:'Enter a valid funding amount and request key.'},{status:400});
		if(error instanceof Error&&error.message==='REMOTE_MODE_REQUIRED')return NextResponse.json({error:'BtradeCapital Bank funding is available in Real mode only.'},{status:403});
		if(error instanceof Error&&['ACCOUNT_UNAVAILABLE','ACCOUNT_RESTRICTED','BANK_ACCOUNT_FROZEN','BANK_ACCOUNT_CLOSED'].includes(error.message))return NextResponse.json({error:'This account is not eligible for bank funding.'},{status:403});
		if(error instanceof Error&&error.message==='INSUFFICIENT_WALLET_BALANCE')return NextResponse.json({error:'Insufficient available BtradeCapital Wallet balance.'},{status:409});
		if(error instanceof Error&&error.message==='IDEMPOTENCY_KEY_REUSED')return NextResponse.json({error:'This request key has already been used for a different transfer.'},{status:409});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many bank funding requests. Try again later.'},{status:429});
		if(error&&typeof error==='object'&&'code'in error&&['P2002','P2034'].includes(String(error.code)))return NextResponse.json({error:'The account changed during this transfer. Retry with the same request key.'},{status:409});
		console.error('Wallet-to-bank transfer failed.',error&&typeof error==='object'&&'code'in error?String(error.code):error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to complete the bank funding transfer.'},{status:503});
	}
}
