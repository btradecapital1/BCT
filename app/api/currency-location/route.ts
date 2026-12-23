import {NextResponse} from 'next/server';
import {detectRequestCountry} from '@/lib/currency-location';
import {currencyForCountry} from '@/lib/display-currency';

export const dynamic='force-dynamic';

export async function GET(request:Request){
	const country=await detectRequestCountry(request);
	return NextResponse.json({country,currency:currencyForCountry(country)},{headers:{'Cache-Control':'private, no-store'}});
}
