import {NextResponse} from 'next/server';
import {requireAdmin} from '@/lib/auth';

export async function POST(){
	try{
		await requireAdmin();
		return NextResponse.json(
			{error:'Manual synthetic market-price updates are disabled. Use configured external market data.'},
			{status:410,headers:{'Cache-Control':'private, no-store'}},
		);
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		console.error('Admin market update authorization failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to verify market update permissions.'},{status:503});
	}
}
