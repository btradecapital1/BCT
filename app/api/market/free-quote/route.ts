import {NextResponse} from 'next/server';
import {getFreeMarketQuote,getFreeMarketQuotes} from '@/lib/free-market-quotes';
import {requireUser} from '@/lib/auth';
import {getServerConfiguration} from '@/lib/config/env';

export const dynamic='force-dynamic';

/** Authenticated free-quote lookup — no paid API keys required. */
export async function GET(request:Request){
	try{
		await requireUser();
		const marketData=getServerConfiguration().marketData;
		const {searchParams}=new URL(request.url);
		const symbol=searchParams.get('symbol')?.trim();
		const symbols=searchParams.get('symbols')?.split(',').map(s=>s.trim()).filter(Boolean)??[];
		if(symbols.length){
			const requested=symbols.slice(0,20);
			const map=await getFreeMarketQuotes(requested,marketData);
			return NextResponse.json({
				quotes:Object.fromEntries([...map.entries()]),
			},{headers:{'Cache-Control':'private, no-store'}});
		}
		if(!symbol)return NextResponse.json({error:'Provide symbol or symbols.'},{status:400});
		const quote=await getFreeMarketQuote(symbol,marketData);
		if(!quote)return NextResponse.json({error:'No free quote available for this symbol.'},{status:404});
		return NextResponse.json(quote,{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		return NextResponse.json({error:'Free market quote is temporarily unavailable.'},{status:503});
	}
}
