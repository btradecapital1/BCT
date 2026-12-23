import {Prisma,WalletOperationStatus,WalletOperationType} from '@prisma/client';
import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {balance} from '@/lib/ledger';
import {SUPPORTED_CURRENCIES} from '@/lib/config/simulation';
import {availableWalletAmount,getWalletReservations} from '@/lib/real-wallet-reservations';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {jsonSafe} from '@/lib/serializers';
import {AdminDirectDepositError,createAdminDirectDeposit} from '@/lib/admin-direct-deposits';

const depositSchema=z.object({
	userId:z.string().trim().min(1).max(128),
	amount:z.string().trim().max(20),
	currency:z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
	reason:z.string().trim().max(300).optional(),
	internalReference:z.string().trim().max(120).optional(),
	idempotencyKey:z.string().uuid(),
}).strict();
const dateSchema=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function userSearchWhere(search:string):Prisma.UserWhereInput{
	const terms=search.trim().split(/\s+/).filter(Boolean);
	return {
		AND:terms.map(term=>({OR:[
			{id:{contains:term,mode:'insensitive'}},
			{email:{contains:term,mode:'insensitive'}},
			{aureviaExchangeId:{contains:term,mode:'insensitive'}},
			{name:{contains:term,mode:'insensitive'}},
			{firstName:{contains:term,mode:'insensitive'}},
			{middleName:{contains:term,mode:'insensitive'}},
			{lastName:{contains:term,mode:'insensitive'}},
		]})),
	};
}

function displayName(user:{name:string|null;firstName:string|null;middleName:string|null;lastName:string|null}){
	return user.name?.trim()||[user.firstName,user.middleName,user.lastName].filter(Boolean).join(' ').trim()||'BtradeCapital user';
}

function parseDate(value:string|null){
	if(!value)return null;
	if(!dateSchema.safeParse(value).success)return undefined;
	const date=new Date(`${value}T00:00:00.000Z`);
	if(Number.isNaN(date.getTime())||date.toISOString().slice(0,10)!==value)return undefined;
	return date;
}

async function findEligibleUsers(search:string){
	if(!search.trim())return [];
	const users=await db.user.findMany({
		where:{
			...userSearchWhere(search),
			role:'USER',
			status:'ACTIVE',
			depositEnabled:true,
			accountRestricted:false,
		},
		select:{id:true,aureviaExchangeId:true,email:true,name:true,firstName:true,middleName:true,lastName:true,accountMode:true},
		orderBy:{createdAt:'desc'},
		take:25,
	});
	if(!users.length)return [];
	const accounts=await db.ledgerAccount.findMany({
		where:{OR:users.map(user=>({userId:user.id,accountMode:user.accountMode,currency:{in:[...SUPPORTED_CURRENCIES]},code:{startsWith:`USER:${user.id}:${user.accountMode}:`}}))},
		select:{id:true,userId:true,accountMode:true,currency:true},
		orderBy:{currency:'asc'},
	});
	const accountsByUser=new Map<string,typeof accounts>();
	for(const account of accounts){
		if(!account.userId)continue;
		const items=accountsByUser.get(account.userId)||[];
		items.push(account);
		accountsByUser.set(account.userId,items);
	}
	return Promise.all(users.map(async user=>{
		const walletAccounts=accountsByUser.get(user.id)||[];
		const wallets=await Promise.all((walletAccounts.length?walletAccounts:[{id:'',userId:user.id,accountMode:user.accountMode,currency:'USD'}]).map(async account=>{
			const currentBalance=account.id?await balance(db,account.id,account.currency):new Prisma.Decimal(0);
			const reservations=await getWalletReservations(db,user.id,user.accountMode,account.currency);
			return {currency:account.currency,balance:currentBalance,availableBalance:availableWalletAmount(currentBalance,reservations)};
		}));
		return {id:user.id,accountIdentifier:user.aureviaExchangeId||user.id,name:displayName(user),email:user.email,accountMode:user.accountMode,wallets};
	}));
}

async function findHistory(request:Request){
	const params=new URL(request.url).searchParams;
	const userSearch=params.get('user')?.trim().slice(0,120)||'';
	const reference=params.get('reference')?.trim().slice(0,120)||'';
	const currency=params.get('currency')?.trim().toUpperCase()||'';
	if(currency&&!/^[A-Z]{3}$/.test(currency))return NextResponse.json({error:'Invalid currency filter.'},{status:400});
	const from=parseDate(params.get('from'));
	const to=parseDate(params.get('to'));
	if(from===undefined||to===undefined||from&&to&&from>to)return NextResponse.json({error:'Invalid date filter.'},{status:400});
	const createdAt:Prisma.DateTimeFilter|undefined=from||to?{
		...(from?{gte:from}:{}),
		...(to?{lt:new Date(to.getTime()+24*60*60_000)}:{}),
	}:undefined;
	const userFilter=userSearch?{user:{is:userSearchWhere(userSearch)}}:{};
	const commonWhere={
		type:WalletOperationType.ADMIN_DIRECT_DEPOSIT,
		...(currency?{currency}:{}),
		...(createdAt?{createdAt}:{}),
		...(reference?{reference:{contains:reference,mode:'insensitive' as const}}:{}),
		...userFilter,
	};
	const [operations,failedAudits]=await Promise.all([
		db.walletOperation.findMany({
			where:commonWhere,
			include:{user:{select:{id:true,name:true,firstName:true,middleName:true,lastName:true,email:true,aureviaExchangeId:true}}},
			orderBy:{createdAt:'desc'},
			take:100,
		}),
		db.auditLog.findMany({
			where:{action:'ADMIN_DIRECT_DEPOSIT_FAILED',entity:'ADMIN_DIRECT_DEPOSIT',...(createdAt?{createdAt}:{})},
			include:{actor:{select:{id:true,name:true,email:true}}},
			orderBy:{createdAt:'desc'},
			take:100,
		}),
	]);
	const operationAudits=operations.length?await db.auditLog.findMany({
		where:{action:'ADMIN_DIRECT_DEPOSIT',entity:'WALLET_OPERATION',entityId:{in:operations.map(operation=>operation.id)}},
		include:{actor:{select:{id:true,name:true,email:true}}},
		orderBy:{createdAt:'desc'},
	}):[];
	const auditByOperation=new Map(operationAudits.map(audit=>[audit.entityId,audit]));
	const successful=operations.map(operation=>{
		const audit=auditByOperation.get(operation.id);
		const metadata=audit?.metadata&&typeof audit.metadata==='object'&&!Array.isArray(audit.metadata)?audit.metadata as Record<string,unknown>:{};
		const name=displayName(operation.user);
		return {
			id:operation.id,
			reference:operation.reference,
			user:{id:operation.user.id,name,email:operation.user.email,accountIdentifier:operation.user.aureviaExchangeId||operation.user.id},
			amount:operation.amount,
			currency:operation.currency,
			previousBalance:metadata.previousBalance??null,
			newBalance:metadata.newBalance??null,
			admin:audit?.actor?{id:audit.actor.id,name:audit.actor.name,email:audit.actor.email}:null,
			reason:typeof metadata.reason==='string'?metadata.reason:null,
			internalReference:typeof metadata.internalReference==='string'?metadata.internalReference:null,
			status:operation.status,
			createdAt:operation.createdAt,
		};
	});
	const failureRows=failedAudits.map(audit=>{
		const metadata=audit.metadata&&typeof audit.metadata==='object'&&!Array.isArray(audit.metadata)?audit.metadata as Record<string,unknown>:{};
		const failureCurrency=typeof metadata.currency==='string'?metadata.currency:'';
		const failureReference=typeof metadata.reference==='string'?metadata.reference:`FAILED:${audit.entityId||audit.id}`;
		const failureUser=typeof metadata.userId==='string'?metadata.userId:'';
		const name=typeof metadata.userName==='string'?metadata.userName:'BtradeCapital user';
		const email=typeof metadata.userEmail==='string'?metadata.userEmail:null;
		const matchesUser=!userSearch||[failureUser,name,email||''].some(value=>value.toLowerCase().includes(userSearch.toLowerCase()));
		const matchesCurrency=!currency||failureCurrency===currency;
		const matchesReference=!reference||failureReference.toLowerCase().includes(reference.toLowerCase());
		if(!matchesUser||!matchesCurrency||!matchesReference)return null;
		return {
			id:audit.id,
			reference:failureReference,
			user:{id:failureUser,name,email,accountIdentifier:failureUser},
			amount:typeof metadata.amount==='string'?metadata.amount:'0',
			currency:failureCurrency,
			previousBalance:null,
			newBalance:null,
			admin:audit.actor,
			reason:typeof metadata.reason==='string'?metadata.reason:null,
			internalReference:typeof metadata.internalReference==='string'?metadata.internalReference:null,
			status:WalletOperationStatus.FAILED,
			createdAt:audit.createdAt,
		};
	}).filter((row):row is NonNullable<typeof row>=>row!==null);
	const transactions=[...successful,...failureRows].sort((a,b)=>new Date(b.createdAt).getTime()-new Date(a.createdAt).getTime()).slice(0,100);
	return NextResponse.json(jsonSafe({transactions}),{headers:{'Cache-Control':'private, no-store'}});
}

export async function GET(request:Request){
	try{
		await requireAdmin();
		if(new URL(request.url).searchParams.get('history')==='true')return await findHistory(request);
		const search=new URL(request.url).searchParams.get('search')?.trim().slice(0,120)||'';
		return NextResponse.json(jsonSafe({users:await findEligibleUsers(search)}),{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		console.error('Direct deposit data unavailable.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Direct deposit data is temporarily unavailable.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}

export async function POST(request:Request){
	let admin:{id:string}|undefined;
	let input:z.infer<typeof depositSchema>|undefined;
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		admin=await requireAdmin();
		input=depositSchema.parse(await request.json());
		const result=await createAdminDirectDeposit({...input,adminId:admin.id});
		return NextResponse.json(jsonSafe({
			...result,
			operation:{
				id:result.operation.id,
				reference:result.operation.reference,
				createdAt:result.operation.createdAt,
				amount:result.operation.amount,
				currency:result.operation.currency,
				accountMode:result.operation.accountMode,
			},
		}),{status:result.replayed?200:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(admin&&input&&!(error&&typeof error==='object'&&'code'in error&&['P2002','P2034'].includes(String(error.code)))){
			const failureCode=error instanceof Error&&/^[A-Z0-9_]{2,64}$/.test(error.message)?error.message:'TRANSACTION_FAILED';
			try{
				const recipient=await db.user.findUnique({where:{id:input.userId},select:{name:true,firstName:true,middleName:true,lastName:true,email:true}});
				await db.auditLog.create({data:{
					actorId:admin.id,
					action:'ADMIN_DIRECT_DEPOSIT_FAILED',
					entity:'ADMIN_DIRECT_DEPOSIT',
					entityId:input.idempotencyKey,
					metadata:{
						userId:input.userId,
						userName:recipient?displayName(recipient):'BtradeCapital user',
						userEmail:recipient?.email??null,
						amount:input.amount,
						currency:input.currency,
						reason:input.reason||null,
						internalReference:input.internalReference||null,
						reference:`FAILED:${input.idempotencyKey}`,
						status:'FAILED',
						failureCode,
					},
				}});
			}catch(auditError){
				console.error('Failed direct-deposit attempt could not be recorded.',auditError instanceof Error?auditError.name:'UnknownError');
			}
		}
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		if(error instanceof ZodError)return NextResponse.json({error:'Enter a valid user, positive amount, currency, and request key.'},{status:400});
		if(error instanceof AdminDirectDepositError){
			const responseStatus=['CUSTOMER_ACCOUNT_REQUIRED'].includes(error.code)?404:
				['ACCOUNT_RESTRICTED','DEPOSITS_DISABLED'].includes(error.code)?403:
				['ACCOUNT_NOT_ACTIVE','WALLET_CURRENCY_UNAVAILABLE','IDEMPOTENCY_KEY_REUSED'].includes(error.code)?409:400;
			return NextResponse.json({error:error.code.replaceAll('_',' ').toLowerCase()},{status:responseStatus});
		}
		if(error instanceof Error&&error.message==='ADMIN_ACCOUNT_REQUIRED')return NextResponse.json({error:'An active administrator account is required.'},{status:403});
		if(error instanceof Error&&error.message==='PRIMARY_ADMIN_REQUIRED')return NextResponse.json({error:'Only the configured primary administrator can credit wallets.'},{status:403});
		if(error instanceof Error&&error.message==='SINGLE_ADMIN_INVARIANT')return NextResponse.json({error:'The single-administrator policy is not satisfied.'},{status:403});
		if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2034')return NextResponse.json({error:'The wallet changed during the credit. Retry with the same request key.'},{status:409});
		console.error('Direct user deposit failed.',error&&typeof error==='object'&&'code'in error?String(error.code):error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to credit this user wallet.'},{status:503});
	}
}
