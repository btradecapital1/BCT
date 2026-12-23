import {NextResponse} from 'next/server';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {isAllowedMutationOrigin} from '@/lib/request-security';

export async function POST(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		await requireUser();
		return NextResponse.json({
			error:'Digital card funding is unavailable until card delivery is verified and an authorized card-funding provider is configured. No funds were moved.',
		},{status:409,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const status=authFailureStatus(error);
		if(status)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		console.error('Digital card funding availability check failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to verify digital card funding availability.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
