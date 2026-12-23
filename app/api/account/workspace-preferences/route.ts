import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {isAllowedMutationOrigin} from '@/lib/request-security';

const dashboardWidgets=['portfolio','market','watchlist','activity','orders','news'] as const;
const tradingLayouts=['standard','chart-focus','compact'] as const;
const watchlistSortModes=['custom','symbol','change','price'] as const;
const syncedSchema=z.object({
	timeframe:z.enum(['1m','5m','15m','30m','1h','4h','1d','1w']).optional(),
	selectedMarket:z.string().trim().min(1).max(128).optional(),
	tradingLayout:z.enum(tradingLayouts).optional(),
	watchlistPreferences:z.object({
		activeListId:z.string().trim().min(1).max(64),
		selectedSymbol:z.string().trim().min(1).max(48),
		sortMode:z.enum(watchlistSortModes),
	}).strict().optional(),
	dashboardArrangement:z.array(z.enum(dashboardWidgets)).max(dashboardWidgets.length).optional(),
	appearancePreferences:z.object({
		accent:z.enum(['violet','rose','blue','green','amber','forest']),
		textSize:z.enum(['sm','default','lg','xl']),
		uiStyle:z.enum(['rounded','soft','crisp']),
	}).strict().optional(),
	notificationSoundSettings:z.object({
		enabled:z.boolean(),
		volume:z.number().min(0).max(1),
		categories:z.object({
			newNotification:z.boolean(),
			orderSubmitted:z.boolean(),
			orderFilled:z.boolean(),
			orderRejected:z.boolean(),
			depositApproved:z.boolean(),
			depositRejected:z.boolean(),
			withdrawalApproved:z.boolean(),
			withdrawalRejected:z.boolean(),
			withdrawalCompleted:z.boolean(),
			adminMessage:z.boolean(),
			priceAlert:z.boolean(),
			securityImportant:z.boolean(),
		}).strict(),
	}).strict().optional(),
}).strict();
const stateSchema=z.object({
	revision:z.number().int().min(0).optional(),
	synced:syncedSchema,
}).strict();

const privateHeaders={'Cache-Control':'private, no-store'};

function normalizeState(value:z.infer<typeof stateSchema>) {
	const arrangement=value.synced.dashboardArrangement
		?[...new Set(value.synced.dashboardArrangement)]
		:value.synced.dashboardArrangement;
	return {
		version:1,
		updatedAt:new Date().toISOString(),
		synced:{
			...(value.synced.timeframe?{timeframe:value.synced.timeframe}:{}),
			...(value.synced.selectedMarket?{selectedMarket:value.synced.selectedMarket}:{}),
			...(value.synced.tradingLayout?{tradingLayout:value.synced.tradingLayout}:{}),
			...(value.synced.watchlistPreferences?{watchlistPreferences:value.synced.watchlistPreferences}:{}),
			...(arrangement?{dashboardArrangement:arrangement}:{}),
			...(value.synced.appearancePreferences?{appearancePreferences:value.synced.appearancePreferences}:{}),
			...(value.synced.notificationSoundSettings?{notificationSoundSettings:value.synced.notificationSoundSettings}:{}),
		},
	};
}

function errorResponse(error:unknown) {
	if(error instanceof ZodError)return NextResponse.json({error:'Invalid workspace preference state.'},{status:400,headers:privateHeaders});
	const status=authFailureStatus(error);
	if(status===401||status===403)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status,headers:privateHeaders});
	if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Preference requests are temporarily limited.'},{status:429,headers:privateHeaders});
	return NextResponse.json({error:'Unable to access workspace preferences.'},{status:503,headers:privateHeaders});
}

export async function GET() {
	try{
		const user=await requireUser();
		const snapshot=await db.workspacePreferenceSnapshot.findUnique({where:{userId:user.id},select:{state:true,revision:true}});
		return NextResponse.json({state:snapshot?.state??null,revision:snapshot?.revision??0},{headers:privateHeaders});
	}catch(error){
		return errorResponse(error);
	}
}

export async function PUT(request:Request) {
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403,headers:privateHeaders});
		const user=await requireUser();
		await distributedRateLimit(`workspace-preferences-save:${user.id}`,30,60_000);
		const parsed=stateSchema.parse(await request.json());
		const revision=parsed.revision??0;
		const existing=revision>0?await db.workspacePreferenceSnapshot.findUnique({where:{userId:user.id},select:{state:true}}):null;
		const existingState=existing&&typeof existing.state==='object'&&!Array.isArray(existing.state)
			?existing.state as {synced?:unknown}
			:null;
		const existingSynced=syncedSchema.safeParse(existingState?.synced).success
			?syncedSchema.parse(existingState?.synced)
			:{};
		const normalized=normalizeState(parsed);
		const state={...normalized,synced:{...existingSynced,...normalized.synced}};
		if(revision===0){
			try{
				const created=await db.workspacePreferenceSnapshot.create({data:{userId:user.id,state,revision:1},select:{state:true,revision:true}});
				return NextResponse.json(created,{headers:privateHeaders});
			}catch(error){
				if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2002'){
					return NextResponse.json({error:'Workspace preferences changed on another device. Refresh and retry.'},{status:409,headers:privateHeaders});
				}
				throw error;
			}
		}
		const updated=await db.workspacePreferenceSnapshot.updateMany({
			where:{userId:user.id,revision},
			data:{state,revision:{increment:1}},
		});
		if(updated.count!==1)return NextResponse.json({error:'Workspace preferences changed on another device. Refresh and retry.'},{status:409,headers:privateHeaders});
		const snapshot=await db.workspacePreferenceSnapshot.findUniqueOrThrow({where:{userId:user.id},select:{state:true,revision:true}});
		return NextResponse.json(snapshot,{headers:privateHeaders});
	}catch(error){
		return errorResponse(error);
	}
}
