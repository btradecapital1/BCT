import {MARKET_ASSETS,type LiveMarketAsset} from '@/lib/live-market';
import {normalizeTwelveDataWebSocketUrl} from '@/lib/config/env';

const heartbeatIntervalMs=10_000;
const maximumReconnectDelayMs=60_000;
const maximumTickAgeMs=5*60_000;
const latestTickAgeMs=30_000;

export type TwelveDataPriceTick={
	symbol:string;
	price:number;
	updatedAt:string;
	source:'Twelve Data';
	bid:number|null;
	ask:number|null;
	volume:number|null;
};

const latestTicks=new Map<string,TwelveDataPriceTick>();

type StreamSocket=Pick<WebSocket,'readyState'|'send'|'close'>&{
	onopen:((event:Event)=>void)|null;
	onmessage:((event:MessageEvent)=>void)|null;
	onclose:((event:CloseEvent)=>void)|null;
	onerror:((event:Event)=>void)|null;
};

type StreamOptions={
	apiKey:string;
	webSocketUrl:string;
	onPrice:(tick:TwelveDataPriceTick)=>void;
	createSocket?:(url:string)=>StreamSocket;
};

function providerSymbol(asset:LiveMarketAsset){
	if(asset.type==='FOREX'){
		const pair=asset.ticker.replace(/=X$/,'');
		return pair.length===6?`${pair.slice(0,3)}/${pair.slice(3)}`:pair;
	}
	if(asset.type==='CRYPTO')return asset.ticker.replace('-','/');
	return asset.ticker;
}

function normalizeSymbol(value:string){
	return value.toUpperCase().replace(/[^A-Z0-9]/g,'');
}

function createSymbolMap(){
	const symbols=new Map<string,LiveMarketAsset>();
	for(const asset of MARKET_ASSETS){
		if(!['STOCK','FOREX','CRYPTO'].includes(asset.type))continue;
		symbols.set(normalizeSymbol(providerSymbol(asset)),asset);
	}
	return symbols;
}

function finiteNumber(value:unknown){
	if(typeof value==='number'&&Number.isFinite(value))return value;
	if(typeof value==='string'&&value.trim()!==''){
		const number=Number(value);
		if(Number.isFinite(number))return number;
	}
	return null;
}

function tickFromMessage(message:unknown,symbols:Map<string,LiveMarketAsset>):TwelveDataPriceTick|null{
	if(!message||typeof message!=='object'||Array.isArray(message))return null;
	const data=message as Record<string,unknown>;
	if(data.event!=='price'||typeof data.symbol!=='string')return null;
	const asset=symbols.get(normalizeSymbol(data.symbol));
	const price=finiteNumber(data.price);
	const rawTimestamp=finiteNumber(data.timestamp);
	if(!asset||price===null||price<=0||rawTimestamp===null||rawTimestamp<=0)return null;
	const timestamp=rawTimestamp>10_000_000_000?rawTimestamp:rawTimestamp*1000;
	const age=Date.now()-timestamp;
	if(!Number.isFinite(timestamp)||age < -5_000||age>maximumTickAgeMs)return null;
	return {
		symbol:asset.id,price,updatedAt:new Date(timestamp).toISOString(),source:'Twelve Data',
		bid:finiteNumber(data.bid),ask:finiteNumber(data.ask),volume:finiteNumber(data.day_volume),
	};
}

export function getLatestTwelveDataPrice(asset:LiveMarketAsset){
	const tick=latestTicks.get(asset.id);
	if(!tick||Date.now()-Date.parse(tick.updatedAt)>latestTickAgeMs)return null;
	return tick;
}

export function startTwelveDataPriceStream({apiKey,webSocketUrl,onPrice,createSocket}:StreamOptions){
	if(!apiKey.trim()||process.env.AUREVIA_E2E_DISABLE_EXTERNAL_MARKET_DATA==='1')return ()=>{};
	const safeWebSocketUrl=normalizeTwelveDataWebSocketUrl(webSocketUrl);
	if(!safeWebSocketUrl){
		console.warn('[market-data] Twelve Data WebSocket endpoint is invalid.',{errorCode:'INVALID_WEBSOCKET_ENDPOINT'});
		return ()=>{};
	}
	if(typeof globalThis.WebSocket!=='function'&&!createSocket){
		console.warn('[market-data] Twelve Data WebSocket is unavailable.',{errorCode:'WEBSOCKET_UNSUPPORTED'});
		return ()=>{};
	}
	const openSocket=createSocket??((url:string)=>new WebSocket(url));

	const symbols=createSymbolMap();
	const providerSymbols=[...new Set(MARKET_ASSETS
		.filter(asset=>['STOCK','FOREX','CRYPTO'].includes(asset.type))
		.map(providerSymbol))];
	let stopped=false;
	let socket:StreamSocket|null=null;
	let heartbeat:ReturnType<typeof setInterval>|undefined;
	let reconnect:ReturnType<typeof setTimeout>|undefined;
	let reconnectAttempts=0;
	let openedAt=0;
	let providerRejected=false;

	const clearHeartbeat=()=>{
		if(heartbeat!==undefined)clearInterval(heartbeat);
		heartbeat=undefined;
	};
	const scheduleReconnect=()=>{
		if(stopped||providerRejected||reconnect!==undefined)return;
		const delay=Math.min(5_000*2**Math.min(reconnectAttempts,4),maximumReconnectDelayMs);
		reconnectAttempts++;
		reconnect=setTimeout(()=>{
			reconnect=undefined;
			connect();
		},delay);
		reconnect.unref?.();
	};
	const connect=()=>{
		if(stopped)return;
		try{
			const url=new URL('/v1/quotes/price',safeWebSocketUrl);
			url.searchParams.set('apikey',apiKey);
			const current=openSocket(url.toString());
			socket=current;
			current.onopen=()=>{
				if(socket!==current||stopped)return;
				openedAt=Date.now();
				try{
					current.send(JSON.stringify({action:'subscribe',params:{symbols:providerSymbols.join(',')}}));
				}catch{
					current.close();
					return;
				}
				clearHeartbeat();
				heartbeat=setInterval(()=>{
					if(current.readyState!==1)return;
					try{
						current.send(JSON.stringify({action:'heartbeat'}));
					}catch{
						current.close();
					}
				},heartbeatIntervalMs);
				heartbeat.unref?.();
			};
			current.onmessage=event=>{
				if(socket!==current||stopped||typeof event.data!=='string')return;
				try{
					const message=JSON.parse(event.data) as unknown;
					if(message&&typeof message==='object'&&!Array.isArray(message)){
						const response=message as Record<string,unknown>;
						if(response.event==='error'||response.status==='error'){
							providerRejected=true;
							const providerCode=typeof response.code==='number'&&Number.isInteger(response.code)
								?String(response.code)
								:typeof response.code==='string'&&/^[A-Z0-9_]{1,32}$/i.test(response.code)?response.code:undefined;
							console.warn('[market-data] Twelve Data rejected the WebSocket request.',{
								errorCode:'PROVIDER_REQUEST_REJECTED',...(providerCode?{providerCode}:{}),
							});
							current.close();
							return;
						}
					}
					const tick=tickFromMessage(message,symbols);
					if(tick){
						latestTicks.set(tick.symbol,tick);
						onPrice(tick);
					}
				}catch{
					console.warn('[market-data] Ignored an invalid Twelve Data WebSocket message.',{errorCode:'INVALID_STREAM_MESSAGE'});
				}
			};
			current.onerror=()=>{
				if(socket===current&&!stopped)current.close();
			};
			current.onclose=()=>{
				if(socket!==current)return;
				socket=null;
				clearHeartbeat();
				if(Date.now()-openedAt>=60_000)reconnectAttempts=0;
				scheduleReconnect();
			};
		}catch{
			console.warn('[market-data] Twelve Data WebSocket connection failed.',{errorCode:'WEBSOCKET_CONNECTION_FAILED'});
			scheduleReconnect();
		}
	};

	connect();
	return ()=>{
		stopped=true;
		clearHeartbeat();
		if(reconnect!==undefined)clearTimeout(reconnect);
		reconnect=undefined;
		const current=socket;
		socket=null;
		if(current){
			current.onopen=null;
			current.onmessage=null;
			current.onerror=null;
			current.onclose=null;
			current.close();
		}
	};
}
