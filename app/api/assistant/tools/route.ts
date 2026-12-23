import {AccountMode,FundingType} from '@prisma/client';
import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {balance,reservedWithdrawalAmount} from '@/lib/ledger';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {RateLimitError,rateLimit} from '@/lib/rate-limit';

export const dynamic='force-dynamic';

const requestSchema=z.object({
	name:z.literal('get_my_account_overview'),
	arguments:z.object({}).strict().optional(),
}).strict();

export async function POST(request:Request){
	if(!isAllowedMutationOrigin(request)){
		return NextResponse.json({error:'Cross-origin request rejected.'},{status:403,headers:{'Cache-Control':'private, no-store'}});
	}
	try{
		const user=await requireUser();
		rateLimit(`aurevia-ai-tool:${user.id}`,30,60_000);
		const input=requestSchema.parse(await request.json());
		if(input.name!=='get_my_account_overview')return NextResponse.json({error:'Unsupported assistant tool.'},{status:400,headers:{'Cache-Control':'private, no-store'}});

		const account=await db.user.findUnique({
			where:{id:user.id},
			select:{status:true,accountMode:true,approvedTier:true,kycStatus:true},
		});
		if(!account||account.status!=='ACTIVE')return NextResponse.json({error:'This account is unavailable.'},{status:403,headers:{'Cache-Control':'private, no-store'}});

		const accountMode=account.accountMode;
		const ledger=await db.ledgerAccount.findUnique({
			where:{code:`USER:${user.id}:${accountMode}:USD`},
			select:{id:true,currency:true},
		});
		const [ledgerBalance,reserved,fundingRequests]=await Promise.all([
			ledger?balance(db,ledger.id,ledger.currency):Promise.resolve(null),
			accountMode===AccountMode.REAL?reservedWithdrawalAmount(db,user.id,accountMode):Promise.resolve(null),
			db.fundingRequest.findMany({
				where:{userId:user.id,accountMode,type:{in:[FundingType.DEPOSIT,FundingType.WITHDRAWAL]}},
				orderBy:{createdAt:'desc'},
				take:5,
				select:{type:true,status:true,amount:true,currency:true,createdAt:true},
			}),
		]);
		const availableBalance=ledgerBalance&&reserved!==null?ledgerBalance.minus(reserved):ledgerBalance;
		await db.auditLog.create({data:{
			actorId:user.id,
			action:'AUREVIA_AI_USER_CONTEXT_LOOKUP',
			entity:'AUREVIA_AI_ACTIVITY',
			metadata:{eventTypes:['ACCOUNT_OVERVIEW_LOOKUP'],accountMode,externalAction:false},
		}});
		return NextResponse.json({
			accountMode,
			verificationStatus:account.kycStatus,
			approvedTier:account.approvedTier,
			wallet:{
				currency:ledger?.currency??null,
				ledgerBalance:ledgerBalance?.toString()??null,
				availableBalance:availableBalance?.toString()??null,
				kind:accountMode==='DEMO'?'practice balance':'internal BtradeCapital ledger balance',
			},
			fundingRequests:fundingRequests.map(item=>({
				type:item.type,
				status:item.status,
				amount:item.amount.toString(),
				currency:item.currency,
				submittedAt:item.createdAt.toISOString(),
			})),
		},{headers:{'Cache-Control':'private, no-store','Vary':'Cookie'}});
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Unsupported or invalid assistant tool request.'},{status:400,headers:{'Cache-Control':'private, no-store'}});
		if(error instanceof RateLimitError)return NextResponse.json({error:'Assistant account lookups are temporarily rate limited.'},{status:429,headers:{'Cache-Control':'private, no-store','Retry-After':String(error.retryAfterSeconds)}});
		const authStatus=authFailureStatus(error);
		if(authStatus===401)return NextResponse.json({error:'Sign in to access your account information.'},{status:401,headers:{'Cache-Control':'private, no-store'}});
		if(authStatus===403)return NextResponse.json({error:'Your account must accept the current Terms & Conditions to continue.'},{status:403,headers:{'Cache-Control':'private, no-store'}});
		console.error('BtradeCapital AI account lookup failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Your account information is temporarily unavailable.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
