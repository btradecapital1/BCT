import type {TimeframeId} from '@/lib/live-market';

const deviceIdKey='aurevia-device-id:v1';
const workspaceVersion=2;
const chartTimeframes=['1m','5m','15m','30m','1h','4h','1d','1w'] as const satisfies readonly TimeframeId[];
export type WorkspaceTimeframe=typeof chartTimeframes[number];
const marketIdPattern=/^[A-Za-z0-9._:/-]{1,128}$/;
const dashboardWidgets=['portfolio','market','watchlist','activity','orders','news'] as const;
const tradingLayouts=['standard','chart-focus','compact'] as const;
const watchlistSortModes=['custom','symbol','change','price'] as const;
const workspacePaths=[
	'/dashboard','/markets','/trade','/portfolio','/orders','/investments','/wallet','/bank',
	'/cards','/kyc','/settings','/notifications','/activity','/tier','/broadcasts',
	'/community','/tax-services',
] as const;

export type WorkspaceState={
	version:2;
	updatedAt:number;
	lastPath?:string;
	timeframe?:TimeframeId;
	selectedMarket?:string;
	chartView?:{timeframe:TimeframeId;from:number;to:number};
	chartDisplay?:{movingAverages:boolean;rsi:boolean;macd:boolean;volume:boolean;autoFollow:boolean};
	tradingLayout?:typeof tradingLayouts[number];
	watchlistPreferences?:{activeListId:string;selectedSymbol:string;sortMode:typeof watchlistSortModes[number]};
	dashboardArrangement?:string[];
	sidebarCollapsed?:boolean;
};

function isRecord(value:unknown):value is Record<string,unknown>{
	return !!value&&typeof value==='object'&&!Array.isArray(value);
}

export function isChartTimeframe(value:unknown):value is WorkspaceTimeframe{
	return typeof value==='string'&&chartTimeframes.some(timeframe=>timeframe===value);
}

export function isRestorableWorkspacePath(value:unknown):value is string{
	return typeof value==='string'&&workspacePaths.some(path=>value===path||value.startsWith(`${path}/`));
}

function normalizeChartView(value:unknown):WorkspaceState['chartView']{
	if(!isRecord(value)||!isChartTimeframe(value.timeframe)||typeof value.from!=='number'||typeof value.to!=='number')return undefined;
	const nowSeconds=Math.floor(Date.now()/1000);
	if(!Number.isFinite(value.from)||!Number.isFinite(value.to)||value.from<0||value.from>=value.to||value.to>nowSeconds+31_536_000)return undefined;
	return {timeframe:value.timeframe,from:value.from,to:value.to};
}

function normalizeChartDisplay(value:unknown):WorkspaceState['chartDisplay']{
	if(!isRecord(value)||!['movingAverages','rsi','macd','volume','autoFollow'].every(key=>typeof value[key]==='boolean'))return undefined;
	return {
		movingAverages:value.movingAverages===true,
		rsi:value.rsi===true,
		macd:value.macd===true,
		volume:value.volume===true,
		autoFollow:value.autoFollow===true,
	};
}

function normalizeWatchlistPreferences(value:unknown):WorkspaceState['watchlistPreferences']{
	const sortMode=isRecord(value)&&typeof value.sortMode==='string'?watchlistSortModes.find(mode=>mode===value.sortMode):undefined;
	if(!isRecord(value)||typeof value.activeListId!=='string'||value.activeListId.length>64||
		typeof value.selectedSymbol!=='string'||value.selectedSymbol.length>48||
		!sortMode)return undefined;
	return {activeListId:value.activeListId,selectedSymbol:value.selectedSymbol,sortMode};
}

export function getOrCreateDeviceId(storage:Pick<Storage,'getItem'|'setItem'>=window.localStorage){
	const existing=storage.getItem(deviceIdKey);
	if(existing&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing))return existing;
	if(!globalThis.crypto?.randomUUID)throw new Error('Secure device identification is unavailable in this browser.');
	const deviceId=crypto.randomUUID();
	storage.setItem(deviceIdKey,deviceId);
	return deviceId;
}

export function workspaceStorageKey(deviceId:string,userId:string){
	if(!/^[0-9a-f-]{36}$/i.test(deviceId)||!userId||userId.length>200)throw new TypeError('Invalid workspace identity.');
	return `aurevia-workspace:v${workspaceVersion}:${encodeURIComponent(userId)}:${deviceId}`;
}

function parseWorkspaceState(value:unknown):WorkspaceState|null{
	if(!isRecord(value)||value.version!==workspaceVersion||typeof value.updatedAt!=='number'||
		!Number.isFinite(value.updatedAt)||value.updatedAt>Date.now()+60_000||Date.now()-value.updatedAt>180*24*60*60_000)return null;
	const lastPath=isRestorableWorkspacePath(value.lastPath)?value.lastPath:undefined;
	const timeframe=isChartTimeframe(value.timeframe)?value.timeframe:undefined;
	const selectedMarket=typeof value.selectedMarket==='string'&&marketIdPattern.test(value.selectedMarket)
		?value.selectedMarket:undefined;
	const chartView=normalizeChartView(value.chartView);
	const chartDisplay=normalizeChartDisplay(value.chartDisplay);
	const tradingLayout=typeof value.tradingLayout==='string'?tradingLayouts.find(layout=>layout===value.tradingLayout):undefined;
	const watchlistPreferences=normalizeWatchlistPreferences(value.watchlistPreferences);
	const dashboardArrangement=Array.isArray(value.dashboardArrangement)
		?value.dashboardArrangement.filter((widget):widget is typeof dashboardWidgets[number]=>typeof widget==='string'&&dashboardWidgets.some(allowed=>allowed===widget)).filter((widget,index,items)=>items.indexOf(widget)===index).slice(0,dashboardWidgets.length)
		:undefined;
	const sidebarCollapsed=typeof value.sidebarCollapsed==='boolean'?value.sidebarCollapsed:undefined;
	return {
		version:workspaceVersion,updatedAt:value.updatedAt,...(lastPath?{lastPath}:{}),...(timeframe?{timeframe}:{}),...(selectedMarket?{selectedMarket}:{}),
		...(chartView?{chartView}:{}),...(chartDisplay?{chartDisplay}:{}),...(tradingLayout?{tradingLayout}:{}),
		...(watchlistPreferences?{watchlistPreferences}:{}),...(dashboardArrangement?{dashboardArrangement}:{}),...(sidebarCollapsed!==undefined?{sidebarCollapsed}:{}),
	};
}

export function readWorkspaceState(storage:Pick<Storage,'getItem'|'setItem'>,key:string):WorkspaceState|null{
	let serialized=storage.getItem(key);
	if(!serialized&&key.includes(`aurevia-workspace:v${workspaceVersion}:`)){
		const legacyKey=key.replace(`aurevia-workspace:v${workspaceVersion}:`,'aurevia-workspace:v1:');
		serialized=storage.getItem(legacyKey);
	}
	if(!serialized)return null;
	let value:unknown;
	try{value=JSON.parse(serialized)}catch{return null}
	const restored=parseWorkspaceState(value);
	if(restored)return restored;
	if(!isRecord(value)||value.version!==1||!key.includes(`aurevia-workspace:v${workspaceVersion}:`))return null;
	const migrated=parseWorkspaceState({...value,version:workspaceVersion});
	if(!migrated)return null;
	storage.setItem(key,JSON.stringify(migrated));
	return migrated;
}

export function writeWorkspaceState(storage:Pick<Storage,'setItem'>,key:string,state:Omit<WorkspaceState,'version'|'updatedAt'>){
	const chartView=normalizeChartView(state.chartView);
	const chartDisplay=normalizeChartDisplay(state.chartDisplay);
	const watchlistPreferences=normalizeWatchlistPreferences(state.watchlistPreferences);
	const safeState:WorkspaceState={
		version:workspaceVersion,
		updatedAt:Date.now(),
		...(isRestorableWorkspacePath(state.lastPath)?{lastPath:state.lastPath}:{}),
		...(isChartTimeframe(state.timeframe)?{timeframe:state.timeframe}:{}),
		...(typeof state.selectedMarket==='string'&&marketIdPattern.test(state.selectedMarket)?{selectedMarket:state.selectedMarket}:{}),
		...(chartView?{chartView}:{}),
		...(chartDisplay?{chartDisplay}:{}),
		...(typeof state.tradingLayout==='string'&&tradingLayouts.some(layout=>layout===state.tradingLayout)?{tradingLayout:state.tradingLayout}:{}),
		...(watchlistPreferences?{watchlistPreferences}:{}),
		...(Array.isArray(state.dashboardArrangement)?{dashboardArrangement:state.dashboardArrangement.filter((widget):widget is typeof dashboardWidgets[number]=>typeof widget==='string'&&dashboardWidgets.some(allowed=>allowed===widget)).filter((widget,index,items)=>items.indexOf(widget)===index).slice(0,dashboardWidgets.length)}:{}),
		...(typeof state.sidebarCollapsed==='boolean'?{sidebarCollapsed:state.sidebarCollapsed}:{}),
	};
	storage.setItem(key,JSON.stringify(safeState));
}
