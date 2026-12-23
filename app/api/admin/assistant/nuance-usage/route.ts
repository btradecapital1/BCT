import {NextResponse} from 'next/server';
import {requireAdmin} from '@/lib/auth';
import {NuanceApiError,getNuanceUsage} from '@/lib/nuance-live';

export const dynamic='force-dynamic';

export async function GET(){
	try{
		await requireAdmin();
		const usage=await getNuanceUsage();
		return NextResponse.json(usage,{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401,headers:{'Cache-Control':'private, no-store'}});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403,headers:{'Cache-Control':'private, no-store'}});
		if(error instanceof Error&&error.message==='NUANCE_NOT_CONFIGURED')return NextResponse.json({error:'Nuance usage monitoring is not configured.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
		if(error instanceof NuanceApiError){
			console.warn('Nuance usage request failed.',{status:error.status});
			return NextResponse.json({error:'Nuance usage is temporarily unavailable.'},{status:502,headers:{'Cache-Control':'private, no-store'}});
		}
		console.error('Nuance usage could not be loaded.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Nuance usage is temporarily unavailable.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
