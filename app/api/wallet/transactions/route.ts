import {FundingStatus,FundingType,Prisma} from '@prisma/client';
import {NextResponse} from 'next/server';
import {z} from 'zod';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {jsonSafe} from '@/lib/serializers';
import {getWalletLedgerActivity} from '@/lib/wallet-history';

const pageSize=20;
const pageSchema=z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const typeSchema=z.enum(['ALL',FundingType.DEPOSIT,FundingType.WITHDRAWAL]);
const statusSchema=z.enum(['ALL','PENDING','APPROVED','REJECTED']);
const inProgressStatuses=[FundingStatus.PENDING,FundingStatus.PENDING_REVIEW,FundingStatus.PROCESSING];
const approvalActions=['FUNDING_APPROVED','BTC_DEPOSIT_APPROVED','WITHDRAWAL_APPROVE'];
const rejectionActions=['FUNDING_REJECTED','WITHDRAWAL_REJECT','WITHDRAWAL_FAIL'];

export async function GET(request:Request){
	try{
		const user=await requireUser();
		const currentUser=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!currentUser||currentUser.status!=='ACTIVE')return NextResponse.json({error:'Wallet account is unavailable.'},{status:403});

		const searchParams=new URL(request.url).searchParams;
		const parsedPage=pageSchema.safeParse(searchParams.get('page')??'1');
		const parsedType=typeSchema.safeParse(searchParams.get('type')??'ALL');
		const parsedStatus=statusSchema.safeParse(searchParams.get('status')??'ALL');
		if(!parsedPage.success||!parsedType.success||!parsedStatus.success)return NextResponse.json({error:'Invalid transaction history page or filter.'},{status:400});

		const where:Prisma.FundingRequestWhereInput={userId:user.id,accountMode:currentUser.accountMode};
		const typeWhere:Prisma.FundingRequestWhereInput=parsedType.data==='ALL'?where:{...where,type:parsedType.data};
		const statusWhere:Prisma.FundingRequestWhereInput=parsedStatus.data==='ALL'?typeWhere:{
			...typeWhere,
			status:parsedStatus.data==='PENDING'?{in:inProgressStatuses}:parsedStatus.data==='APPROVED'?{in:[FundingStatus.APPROVED,FundingStatus.COMPLETED]}:{in:[FundingStatus.REJECTED,FundingStatus.FAILED,FundingStatus.CANCELLED]},
		};
		const [totalCount,filteredCount,pendingCount,totals]=await Promise.all([
			db.fundingRequest.count({where}),
			db.fundingRequest.count({where:statusWhere}),
			db.fundingRequest.count({where:{...where,status:{in:inProgressStatuses}}}),
			db.fundingRequest.groupBy({by:['type','currency'],where,_sum:{amount:true}}),
		]);
		const pageCount=Math.max(1,Math.ceil(filteredCount/pageSize));
		const page=Math.min(parsedPage.data,pageCount);
		const records=await db.fundingRequest.findMany({
			where:statusWhere,
			orderBy:[{createdAt:'desc'},{id:'desc'}],
			skip:(page-1)*pageSize,
			take:pageSize,
			select:{id:true,type:true,method:true,amount:true,currency:true,status:true,accountMode:true,createdAt:true,updatedAt:true,transactionReference:true,note:true},
		});
		const audits=records.length?await db.auditLog.findMany({
			where:{entity:'FUNDING',entityId:{in:records.map(record=>record.id)},action:{in:[...approvalActions,...rejectionActions]}},
			select:{entityId:true,action:true,metadata:true},
			orderBy:{createdAt:'desc'},
		}):[];
		const auditByRequest=new Map<string,{approved:boolean;reviewReason?:string}>();
		for(const audit of audits){
			if(!audit.entityId||auditByRequest.has(audit.entityId))continue;
			const metadata=audit.metadata&&typeof audit.metadata==='object'&&!Array.isArray(audit.metadata)?audit.metadata as Record<string,unknown>:{};
			auditByRequest.set(audit.entityId,{approved:approvalActions.includes(audit.action),...(typeof metadata.reviewReason==='string'?{reviewReason:metadata.reviewReason}:{})});
		}
		const transactions=records.map(record=>{
			const audit=auditByRequest.get(record.id);
			const status=audit?.approved&&(record.status===FundingStatus.PENDING||record.status===FundingStatus.PENDING_REVIEW)?FundingStatus.APPROVED:record.status;
			return {...record,status,...(status===FundingStatus.REJECTED||status===FundingStatus.FAILED?{reviewReason:audit?.reviewReason}:{})};
		});
		const sumUsd=(type:FundingType)=>totals
			.filter(item=>item.type===type&&item.currency.toUpperCase()==='USD')
			.reduce((sum,item)=>sum.plus(item._sum.amount??0),new Prisma.Decimal(0));

		const ledgerActivity=await getWalletLedgerActivity(user.id,currentUser.accountMode,100);
		return NextResponse.json(jsonSafe({
			accountMode:currentUser.accountMode,
			type:parsedType.data,
			status:parsedStatus.data,
			transactions,
			ledgerActivity,
			page,
			pageSize,
			pageCount,
			filteredCount,
			totalCount,
			pendingCount,
			totalUsdDeposits:sumUsd(FundingType.DEPOSIT),
			totalUsdWithdrawals:sumUsd(FundingType.WITHDRAWAL),
		}),{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
		console.error(`Wallet transaction history unavailable (${/^[A-Z0-9_]{2,32}$/.test(code)?code:error instanceof Error?error.name:'UnknownError'}).`);
		return NextResponse.json({error:'Transaction history is temporarily unavailable.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
