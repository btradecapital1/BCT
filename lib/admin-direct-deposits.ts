import {NotificationType,Prisma,PrismaClient,WalletOperationStatus,WalletOperationType} from '@prisma/client';
import {randomUUID} from 'node:crypto';
import {SUPPORTED_CURRENCIES} from '@/lib/config/simulation';
import {db} from '@/lib/db';
import {createNotification} from '@/lib/notifications';
import {balance,ensureSystemAccount,ensureUserLedger,postDoubleEntry} from '@/lib/ledger';
import {availableWalletAmount,getWalletReservations} from '@/lib/real-wallet-reservations';
import {assertActiveBankAdmin} from '@/lib/platform-bank';

const maximumAmount=new Prisma.Decimal('1000000');
const supportedCurrencies=new Set<string>(SUPPORTED_CURRENCIES);

type Tx=Prisma.TransactionClient|PrismaClient;

export class AdminDirectDepositError extends Error{
	constructor(readonly code:string){super(code);}
}

export type AdminDirectDepositInput={
	adminId:string;
	userId:string;
	amount:string;
	currency:string;
	reason?:string;
	internalReference?:string;
	idempotencyKey:string;
};

function normalizeInput(input:AdminDirectDepositInput){
	const currency=input.currency.trim().toUpperCase();
	const amountText=input.amount.trim();
	const reason=input.reason?.trim()||'';
	const internalReference=input.internalReference?.trim()||'';
	if(!/^[A-Z]{3}$/.test(currency)||!supportedCurrencies.has(currency))throw new AdminDirectDepositError('INVALID_CURRENCY');
	if(!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,10})?$/.test(amountText))throw new AdminDirectDepositError('INVALID_AMOUNT');
	const amount=new Prisma.Decimal(amountText);
	if(!amount.isFinite()||amount.lte(0)||amount.gt(maximumAmount))throw new AdminDirectDepositError('INVALID_AMOUNT');
	const precision=currency==='JPY'?0:2;
	const rounded=amount.toDecimalPlaces(precision,Prisma.Decimal.ROUND_HALF_UP);
	if(!amount.equals(rounded))throw new AdminDirectDepositError('INVALID_AMOUNT_PRECISION');
	if(reason.length>300||internalReference.length>120)throw new AdminDirectDepositError('INVALID_DEPOSIT_DETAILS');
	if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey))throw new AdminDirectDepositError('INVALID_IDEMPOTENCY_KEY');
	return {amount:rounded,currency,reason,internalReference};
}

function metadataObject(value:Prisma.JsonValue|null):Record<string,Prisma.JsonValue|undefined>{
	return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,Prisma.JsonValue|undefined>:{};
}

async function getReplay(tx:Tx,input:AdminDirectDepositInput,values:ReturnType<typeof normalizeInput>,idempotencyKey:string){
	const operation=await tx.walletOperation.findUnique({
		where:{idempotencyKey},
		include:{user:{select:{id:true,name:true,firstName:true,middleName:true,lastName:true,email:true,aureviaExchangeId:true}}},
	});
	if(!operation)return null;
	const audit=await tx.auditLog.findFirst({where:{entity:'WALLET_OPERATION',entityId:operation.id,action:'ADMIN_DIRECT_DEPOSIT'},select:{actorId:true,metadata:true}});
	const metadata=metadataObject(audit?.metadata??null);
	if(operation.type!==WalletOperationType.ADMIN_DIRECT_DEPOSIT||operation.status!==WalletOperationStatus.COMPLETED||
		operation.userId!==input.userId||operation.currency!==values.currency||!operation.amount.equals(values.amount)||
		audit?.actorId!==input.adminId||(metadata.reason??'')!==values.reason||(metadata.internalReference??'')!==values.internalReference){
		throw new AdminDirectDepositError('IDEMPOTENCY_KEY_REUSED');
	}
	return {
		operation,
		user:operation.user,
		previousBalance:String(metadata.previousBalance??'0'),
		newBalance:String(metadata.newBalance??'0'),
		previousAvailableBalance:String(metadata.previousAvailableBalance??metadata.previousBalance??'0'),
		newAvailableBalance:String(metadata.newAvailableBalance??metadata.newBalance??'0'),
		replayed:true,
	};
}

async function postDirectDeposit(tx:Tx,input:AdminDirectDepositInput){
	await assertActiveBankAdmin(tx,input.adminId);
	const values=normalizeInput(input);
	const idempotencyKey=`ADMIN_DIRECT_DEPOSIT:${input.adminId}:${input.idempotencyKey}`;
	const replay=await getReplay(tx,input,values,idempotencyKey);
	if(replay)return replay;

	await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${input.userId} FOR UPDATE`;
	const user=await tx.user.findUnique({
		where:{id:input.userId},
		select:{id:true,name:true,firstName:true,middleName:true,lastName:true,email:true,aureviaExchangeId:true,role:true,status:true,accountMode:true,accountRestricted:true,depositEnabled:true},
	});
	if(!user||user.role!=='USER')throw new AdminDirectDepositError('CUSTOMER_ACCOUNT_REQUIRED');
	if(user.status!=='ACTIVE')throw new AdminDirectDepositError('ACCOUNT_NOT_ACTIVE');
	if(user.accountRestricted)throw new AdminDirectDepositError('ACCOUNT_RESTRICTED');
	if(!user.depositEnabled)throw new AdminDirectDepositError('DEPOSITS_DISABLED');

	const existingCurrency=await tx.ledgerAccount.findFirst({
		where:{userId:user.id,accountMode:user.accountMode,currency:values.currency,code:{startsWith:`USER:${user.id}:${user.accountMode}:`}},
		select:{id:true},
	});
	if(values.currency!=='USD'&&!existingCurrency)throw new AdminDirectDepositError('WALLET_CURRENCY_UNAVAILABLE');
	const userAccount=await ensureUserLedger(tx,user.id,user.accountMode,values.currency);
	const clearingAccount=await ensureSystemAccount(
		tx,
		`SYSTEM:ADMIN_DIRECT_DEPOSIT:${user.accountMode}:${values.currency}`,
		`Administrator direct deposit clearing · ${user.accountMode} · ${values.currency}`,
		values.currency,
		user.accountMode,
	);
	for(const accountId of [userAccount.id,clearingAccount.id].sort()){
		await tx.$queryRaw`SELECT "id" FROM "LedgerAccount" WHERE "id" = ${accountId} FOR UPDATE`;
	}
	const previousBalance=await balance(tx,userAccount.id,values.currency);
	const reservations=await getWalletReservations(tx,user.id,user.accountMode,values.currency);
	const previousAvailableBalance=availableWalletAmount(previousBalance,reservations);
	const reference=`ADMIN_DIRECT_DEPOSIT:${randomUUID()}`;
	const description=values.reason?`Administrative Deposit · ${values.reason}`:'Administrative Deposit';
	await postDoubleEntry(tx,{
		reference,
		description,
		debitAccountId:clearingAccount.id,
		creditAccountId:userAccount.id,
		amount:values.amount,
	});
	const newBalance=await balance(tx,userAccount.id,values.currency);
	const newAvailableBalance=availableWalletAmount(newBalance,reservations);
	const ledgerTransaction=await tx.ledgerTransaction.findUniqueOrThrow({where:{reference},select:{id:true}});
	const operation=await tx.walletOperation.create({data:{
		userId:user.id,
		accountMode:user.accountMode,
		type:WalletOperationType.ADMIN_DIRECT_DEPOSIT,
		status:WalletOperationStatus.COMPLETED,
		amount:values.amount,
		feeAmount:new Prisma.Decimal(0),
		currency:values.currency,
		reference,
		idempotencyKey,
		description,
		ledgerTransactionId:ledgerTransaction.id,
	}});
	await tx.auditLog.create({data:{
		actorId:input.adminId,
		action:'ADMIN_DIRECT_DEPOSIT',
		entity:'WALLET_OPERATION',
		entityId:operation.id,
		metadata:{
			transactionType:'ADMIN_DIRECT_DEPOSIT',
			userId:user.id,
			accountMode:user.accountMode,
			currency:values.currency,
			amount:values.amount.toString(),
			reason:values.reason||null,
			internalReference:values.internalReference||null,
			reference,
			previousBalance:previousBalance.toString(),
			newBalance:newBalance.toString(),
			previousAvailableBalance:previousAvailableBalance.toString(),
			newAvailableBalance:newAvailableBalance.toString(),
			internalLedgerOnly:true,
		},
	}});
	await createNotification(tx,{
		userId:user.id,
		type:NotificationType.ACCOUNT,
		title:'Administrative deposit received',
		message:`${values.amount.toFixed(values.currency==='JPY'?0:2)} ${values.currency} was credited to your ${user.accountMode} wallet. Reference: ${reference}.`,
		dedupeKey:`admin-direct-deposit:${operation.id}`,
		relatedEntity:'LEDGER_TRANSACTION',
		relatedId:ledgerTransaction.id,
		actionUrl:'/wallet/transactions',
	});
	return {
		operation,
		user,
		previousBalance:previousBalance.toString(),
		newBalance:newBalance.toString(),
		previousAvailableBalance:previousAvailableBalance.toString(),
		newAvailableBalance:newAvailableBalance.toString(),
		replayed:false,
	};
}

export async function createAdminDirectDeposit(input:AdminDirectDepositInput){
	const values=normalizeInput(input);
	const idempotencyKey=`ADMIN_DIRECT_DEPOSIT:${input.adminId}:${input.idempotencyKey}`;
	try{
		return await db.$transaction(tx=>postDirectDeposit(tx,input),{
			isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
			maxWait:5_000,
			timeout:20_000,
		});
	}catch(error){
		if(error&&typeof error==='object'&&'code'in error&&['P2002','P2034'].includes(String(error.code))){
			const replay=await getReplay(db,input,values,idempotencyKey);
			if(replay)return replay;
		}
		throw error;
	}
}
