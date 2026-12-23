import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {isAllowedMutationOrigin} from '@/lib/request-security';

const watchlistStateSchema=z.object({
	watchlists:z.array(z.object({
		id:z.string().trim().min(1).max(64),
		name:z.string().trim().min(1).max(36),
		symbols:z.array(z.string().trim().min(1).max(48)).max(200),
	}).strict()).min(1).max(25),
	activeWatchlistId:z.string().trim().min(1).max(64),
	selectedSymbol:z.string().trim().min(1).max(48),
}).strict();
const updateSchema=z.object({
	revision:z.number().int().min(0),
	state:watchlistStateSchema,
}).strict();
const privateHeaders={'Cache-Control':'private, no-store'};

function normalizeState(input:z.infer<typeof watchlistStateSchema>){
	const ids=new Set<string>();
	const watchlists=input.watchlists.flatMap(list=>{
		if(ids.has(list.id))return [];
		ids.add(list.id);
		const symbols=[...new Set(list.symbols.map(symbol=>symbol.toUpperCase()))];
		return [{...list,symbols}];
	});
	const activeWatchlistId=watchlists.some(list=>list.id===input.activeWatchlistId)
		?input.activeWatchlistId
		:watchlists[0]?.id;
	if(!activeWatchlistId)throw new Error('WATCHLIST_STATE_INVALID');
	return {...input,watchlists,activeWatchlistId,selectedSymbol:input.selectedSymbol.toUpperCase()};
}

function responseError(error:unknown){
	if(error instanceof ZodError)return NextResponse.json({error:'Invalid watchlist state.'},{status:400,headers:privateHeaders});
	const status=authFailureStatus(error);
	if(status===401||status===403)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status,headers:privateHeaders});
	if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Watchlist requests are temporarily limited.'},{status:429,headers:privateHeaders});
	if(error instanceof Error&&error.message==='WATCHLIST_STATE_INVALID')return NextResponse.json({error:'Invalid watchlist state.'},{status:400,headers:privateHeaders});
	return NextResponse.json({error:'Unable to access saved watchlists.'},{status:503,headers:privateHeaders});
}

async function activeUser(userId:string){
	const user=await db.user.findUnique({where:{id:userId},select:{status:true}});
	return user?.status==='ACTIVE';
}

export async function GET(){
	try{
		const user=await requireUser();
		if(!await activeUser(user.id))return NextResponse.json({error:'This account is unavailable.'},{status:403,headers:privateHeaders});
		const snapshot=await db.marketWatchlistSnapshot.findUnique({where:{userId:user.id},select:{state:true,revision:true}});
		return NextResponse.json({state:snapshot?.state??null,revision:snapshot?.revision??0},{headers:privateHeaders});
	}catch(error){
		return responseError(error);
	}
}

export async function PUT(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403,headers:privateHeaders});
		const user=await requireUser();
		if(!await activeUser(user.id))return NextResponse.json({error:'This account is unavailable.'},{status:403,headers:privateHeaders});
		await distributedRateLimit(`market-watchlist-save:${user.id}`,30,60_000);
		const {revision,state}=updateSchema.parse(await request.json());
		const normalizedState=normalizeState(state);
		if(revision===0){
			try{
				const created=await db.marketWatchlistSnapshot.create({
					data:{userId:user.id,state:normalizedState,revision:1},
					select:{state:true,revision:true},
				});
				return NextResponse.json(created,{headers:privateHeaders});
			}catch(error){
				if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2002'){
					return NextResponse.json({error:'Watchlists changed on another device. Refresh and retry.'},{status:409,headers:privateHeaders});
				}
				throw error;
			}
		}
		const updated=await db.marketWatchlistSnapshot.updateMany({
			where:{userId:user.id,revision},
			data:{state:normalizedState,revision:{increment:1}},
		});
		if(updated.count!==1)return NextResponse.json({error:'Watchlists changed on another device. Refresh and retry.'},{status:409,headers:privateHeaders});
		const snapshot=await db.marketWatchlistSnapshot.findUniqueOrThrow({
			where:{userId:user.id},select:{state:true,revision:true},
		});
		return NextResponse.json(snapshot,{headers:privateHeaders});
	}catch(error){
		return responseError(error);
	}
}
