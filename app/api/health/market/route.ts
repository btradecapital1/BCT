import {NextResponse} from 'next/server';
import {getServerConfiguration} from '@/lib/config/env';
import {probeFreeMarketProviders} from '@/lib/free-market-quotes';

export const dynamic='force-dynamic';
const PUBLIC_MARKET_HEALTH_TIMEOUT_MS=10_000;

/**
 * Public market free-provider health — for ops and e2e smoke tests.
 * GET /api/health/market
 */
export async function GET(){
	const started=performance.now();
	let timeout:ReturnType<typeof setTimeout>|undefined;
	const providers=await Promise.race([
		probeFreeMarketProviders({
			coingeckoApiKey:getServerConfiguration().marketData.coingeckoApiKey,
		}),
		new Promise<never>((_,reject)=>{
			timeout=setTimeout(()=>reject(new Error('MARKET_HEALTH_TIMEOUT')),PUBLIC_MARKET_HEALTH_TIMEOUT_MS);
		}),
	]).catch(()=>null).finally(()=>{
		if(timeout!==undefined)clearTimeout(timeout);
	});
	if(!providers){
		return NextResponse.json({
			status:'FAILING',
			checkedAt:new Date().toISOString(),
			durationMs:Math.round(performance.now()-started),
			providers:[],
			message:'Market provider health could not be determined.',
		},{status:503,headers:{'Cache-Control':'no-store'}});
	}
	const healthyCount=providers.filter(provider=>provider.status==='HEALTHY').length;
	const availableCount=providers.filter(provider=>provider.available).length;
	const staleCount=providers.filter(provider=>provider.status==='STALE').length;
	const status=availableCount===0?'FAILING'
		:healthyCount===providers.length?'HEALTHY'
			:healthyCount===0&&staleCount>0?'STALE'
				:'DEGRADED';
	return NextResponse.json({
		status,
		checkedAt:new Date().toISOString(),
		durationMs:Math.round(performance.now()-started),
		providers,
		message:`${healthyCount}/${providers.length} providers healthy; ${staleCount} stale; ${providers.length-availableCount} failing.`,
	},{
		status:availableCount>0?200:503,
		headers:{'Cache-Control':'no-store'},
	});
}
