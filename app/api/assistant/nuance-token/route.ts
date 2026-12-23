import {NextResponse} from 'next/server';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {createNuanceSessionToken,NuanceApiError} from '@/lib/nuance-live';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {RateLimitError,rateLimit} from '@/lib/rate-limit';

export const dynamic='force-dynamic';

export async function POST(request:Request){
	if(!isAllowedMutationOrigin(request)){
		return NextResponse.json({error:'Cross-origin request rejected.'},{status:403,headers:{'Cache-Control':'private, no-store'}});
	}
	try{
		const user=await requireUser();
		rateLimit(`nuance-token:${user.id}`,5,60_000);
		const account=await db.user.findUnique({where:{id:user.id},select:{status:true}});
		if(account?.status!=='ACTIVE')return NextResponse.json({error:'This account is unavailable.'},{status:403,headers:{'Cache-Control':'private, no-store'}});

		const session=await createNuanceSessionToken(user.id);
		await db.auditLog.create({data:{
			actorId:user.id,
			action:'AUREVIA_AI_NUANCE_SESSION_TOKEN_ISSUED',
			entity:'AUREVIA_AI_ACTIVITY',
			metadata:{provider:'Nuance Live',tokenIssued:true,expiresAt:session.expiresAt},
		}});
		return NextResponse.json({
			token:session.token,
			expiresAt:session.expiresAt,
			maxSessionSeconds:session.maxSessionSeconds,
		},{headers:{'Cache-Control':'private, no-store','Vary':'Cookie'}});
	}catch(error){
		if(error instanceof RateLimitError)return NextResponse.json({error:'Voice sessions are temporarily rate limited. Try again shortly.'},{status:429,headers:{'Cache-Control':'private, no-store','Retry-After':String(error.retryAfterSeconds)}});
		const authStatus=authFailureStatus(error);
		if(authStatus===401)return NextResponse.json({error:'Sign in to start a voice conversation.'},{status:401,headers:{'Cache-Control':'private, no-store'}});
		if(authStatus===403)return NextResponse.json({error:'Your account must accept the current Terms & Conditions to continue.'},{status:403,headers:{'Cache-Control':'private, no-store'}});
		if(error instanceof Error&&error.message==='NUANCE_NOT_CONFIGURED')return NextResponse.json({error:'Nuance voice is not configured. Text assistance remains available.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
		if(error instanceof NuanceApiError){
			console.warn('Nuance session token request failed.',{status:error.status});
			return NextResponse.json({error:'Nuance could not start a voice session. Text assistance remains available.'},{status:502,headers:{'Cache-Control':'private, no-store'}});
		}
		console.error('BtradeCapital AI voice session could not be created.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Voice assistance is temporarily unavailable. Text assistance remains available.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
