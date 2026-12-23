import {NextResponse} from 'next/server';
import {db} from '@/lib/db';
import {jsonSafe} from '@/lib/serializers';
import {getMarketAssetForTradingSymbol,isExternalMarketDataSource,MarketDataError,type TimeframeId} from '@/lib/live-market';
import {getServerConfiguration} from '@/lib/config/env';
import {getAdditionalMarketProviderKeys,getMarketHistoryWithFallback} from '@/lib/market-data-service';

const rangeTimeframes:Record<string,TimeframeId>={'1d':'1m','5d':'5m','1m':'15m','3m':'30m','1y':'4h','max':'1d'};

export async function GET(req:Request){
  const url=new URL(req.url); const instrumentId=url.searchParams.get('instrumentId');
  const range=url.searchParams.get('range');
  if(range&&!Object.hasOwn(rangeTimeframes,range))return NextResponse.json({error:'Unsupported candle range.'},{status:400});
  const limit=Math.min(Math.max(Number(url.searchParams.get('limit')||120),1),500);
  if(!instrumentId)return NextResponse.json({error:'instrumentId is required'},{status:400});
  const instrument=await db.instrument.findUnique({where:{id:instrumentId},select:{symbol:true}});
  const asset=instrument?getMarketAssetForTradingSymbol(instrument.symbol):undefined;
  if(!asset)return NextResponse.json({error:'No authoritative market-data symbol is configured for this instrument.'},{status:404});
  const timeframe=range?rangeTimeframes[range]:'1d';
  try{
    const config=getServerConfiguration();
    const history=await getMarketHistoryWithFallback(asset,timeframe,getAdditionalMarketProviderKeys(config.marketData));
    if(!history.candles.length||!isExternalMarketDataSource(history.source)){
      throw new MarketDataError('External historical candles are unavailable.',503);
    }
    const candles=history.candles.slice(-limit).map(candle=>({
      ts:new Date(candle.time*1_000).toISOString(),
      open:candle.open,high:candle.high,low:candle.low,close:candle.close,volume:candle.volume,
    }));
    return NextResponse.json(jsonSafe(candles),{headers:{
      'Cache-Control':history.isStale?'private, no-store':'public, s-maxage=15, stale-while-revalidate=30',
      'X-Market-Data-Source':history.source,
      'X-Market-Data-Exchange':history.exchange??'UNKNOWN',
      'X-Market-Data-Status':history.isStale?'STALE':'AVAILABLE',
      'X-Market-Data-Timeframe':timeframe,
    }});
  }catch(error){
    return NextResponse.json({
      error:error instanceof MarketDataError?error.message:'Twelve Data candles are temporarily unavailable.',
      source:'Unavailable',
    },{status:503,headers:{'Cache-Control':'private, no-store'}});
  }
}
