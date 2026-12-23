import {NextResponse} from 'next/server';
import {getValidatedMarketCatalogue} from '@/lib/market-catalogue';

export const dynamic='force-dynamic';
export const revalidate=0;

export async function GET(){
	const catalogue=await getValidatedMarketCatalogue();
	return NextResponse.json(catalogue,{headers:{'Cache-Control':'private, no-store'}});
}
