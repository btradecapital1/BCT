import {createHash} from 'node:crypto';
import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {isAllowedMutationOrigin} from '@/lib/request-security';

const schema=z.object({
	deviceId:z.string().uuid(),
	deviceLabel:z.string().trim().min(1).max(64).optional(),
}).strict();

export async function PUT(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser({skipTermsAcceptance:true});
		const {deviceId,deviceLabel}=schema.parse(await request.json());
		const userAgent=request.headers.get('user-agent')?.slice(0,512)||null;
		const updated=await db.securitySession.updateMany({
			where:{userId:user.id,sessionHash:user.sessionHash,revokedAt:null,expiresAt:{gt:new Date()}},
			data:{
				deviceIdHash:createHash('sha256').update(deviceId).digest('hex'),
				...(deviceLabel?{deviceLabel}:{}),
				...(userAgent?{userAgent}:{}),
			},
		});
		if(updated.count!==1)return NextResponse.json({error:'The current session is no longer active.'},{status:401});
		return NextResponse.json({ok:true},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Invalid device identifier.'},{status:400});
		if(error instanceof SyntaxError)return NextResponse.json({error:'Device request must be valid JSON.'},{status:400});
		const status=authFailureStatus(error);
		if(status===401||status===403)return NextResponse.json({error:status===401?'Unauthorized':'Forbidden'},{status});
		console.error('[security] Current device association failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to associate this device with the current session.'},{status:503});
	}
}
