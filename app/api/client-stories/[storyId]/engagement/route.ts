import {createHash,randomUUID} from 'node:crypto';
import {NextResponse} from 'next/server';
import {Prisma} from '@prisma/client';
import {cookies} from 'next/headers';
import {getServerSession} from 'next-auth';
import {authOptions} from '@/lib/auth-options';
import {db} from '@/lib/db';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {trustedProxyClientIp} from '@/lib/request-ip';

const visitorCookie='aurevia_client_story_visitor';
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request:Request,{params}:{params:Promise<{storyId:string}>}){
	try{
		const {storyId}=await params;
		await distributedRateLimit(`client-story-view-ip:${trustedProxyClientIp(request)||'unknown'}`,120,60_000);
		const session=await getServerSession(authOptions);
		const userId=session?.user?.role==='USER'?session.user.id:null;
		const story=await db.clientStory.findFirst({
			where:{id:storyId,publicationStatus:'PUBLISHED',consentConfirmed:true,deletedAt:null},
			select:{id:true},
		});
		if(!story)return NextResponse.json({error:'Testimonial not found.'},{status:404});
		const cookieStore=await cookies();
		const existing=cookieStore.get(visitorCookie)?.value;
		const visitorId=existing&&uuidPattern.test(existing)?existing:randomUUID();
		const viewerIdentity=userId?`user:${userId}`:`visitor:${visitorId}`;
		const viewerKey=createHash('sha256').update(viewerIdentity).digest('hex');
		const now=new Date();
		const day=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
		try{
			await db.clientStoryEngagement.create({data:{storyId:story.id,viewerKey,day}});
		}catch(error){
			if(!(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2002'))throw error;
			const response=NextResponse.json({recorded:false},{headers:{'Cache-Control':'no-store'}});
			if(!userId&&visitorId!==existing)response.cookies.set(visitorCookie,visitorId,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'lax',path:'/',maxAge:31536000});
			return response;
		}
		const response=NextResponse.json({recorded:true},{headers:{'Cache-Control':'no-store'}});
		if(!userId&&visitorId!==existing)response.cookies.set(visitorCookie,visitorId,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'lax',path:'/',maxAge:31536000});
		return response;
	}catch(error){
		if(error instanceof Error&&error.message==='RATE_LIMITED'){
			return NextResponse.json({error:'Testimonial views are temporarily limited.'},{status:429,headers:{'Cache-Control':'no-store'}});
		}
		console.error('Client story view could not be recorded.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to record testimonial view.'},{status:503,headers:{'Cache-Control':'no-store'}});
	}
}
