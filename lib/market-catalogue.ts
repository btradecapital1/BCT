import {MARKET_ASSETS,CHART_TIMEFRAMES,isExternalMarketDataSource,type LiveMarketAsset,type TimeframeId} from '@/lib/live-market';
import {getAdditionalMarketProviderKeys,getMarketHistoryWithFallback,getMarketQuoteWithFallback} from '@/lib/market-data-service';
import {getServerConfiguration} from '@/lib/config/env';

export type ValidatedMarketAsset=LiveMarketAsset&{supportedTimeframes:TimeframeId[];provider:string};

type CatalogueResult={assets:ValidatedMarketAsset[];updatedAt:string;availableCount:number;unavailableCount:number};

let cache:{expiresAt:number;value:CatalogueResult}|null=null;
let inFlight:Promise<CatalogueResult>|null=null;

async function validateAsset(asset:LiveMarketAsset,providers:ReturnType<typeof getAdditionalMarketProviderKeys>,timeframes:readonly {id:TimeframeId}[]){
	try{
		const quote=await getMarketQuoteWithFallback(asset,providers,{maxWaitMs:2_000});
		if(!quote||quote.isStale||!isExternalMarketDataSource(quote.source))return null;
	}catch{
		return null;
	}
	const primary=await getMarketHistoryWithFallback(asset,'1m',providers).catch(()=>null);
	if(!primary?.candles.length||!isExternalMarketDataSource(primary.source)||primary.isStale)return null;
	const supported=['1m'] as TimeframeId[];
	let provider='';
	for(const timeframe of timeframes.filter(item=>item.id!=='1m')){
		try{
			const history=await getMarketHistoryWithFallback(asset,timeframe.id,providers);
			if(history.candles.length&&isExternalMarketDataSource(history.source)&&!history.isStale){
				supported.push(timeframe.id);
				provider=provider||history.source;
			}
		}catch{}
	}
	provider=provider||primary.source;
	return {...asset,supportedTimeframes:supported,provider};
}

export async function getValidatedMarketCatalogue(){
	if(cache&&cache.expiresAt>Date.now())return cache.value;
	if(inFlight)return inFlight;
	inFlight=(async()=>{
		const config=getServerConfiguration();
		const providers=getAdditionalMarketProviderKeys(config.marketData);
		const assets:ValidatedMarketAsset[]=[];
		for(let offset=0;offset<MARKET_ASSETS.length;offset+=6){
			const batch=await Promise.all(MARKET_ASSETS.slice(offset,offset+6).map(asset=>validateAsset(asset,providers,CHART_TIMEFRAMES)));
			assets.push(...batch.filter((asset):asset is ValidatedMarketAsset=>!!asset));
		}
		const value={
			assets,
			updatedAt:new Date().toISOString(),
			availableCount:assets.length,
			unavailableCount:MARKET_ASSETS.length-assets.length,
		};
		cache={expiresAt:Date.now()+5*60_000,value};
		return value;
	})().finally(()=>{inFlight=null});
	return inFlight;
}
