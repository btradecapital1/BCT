import {NextResponse} from 'next/server';
import {Prisma} from '@prisma/client';
import {z,ZodError} from 'zod';
import {requireUser,authFailureStatus} from '@/lib/auth';
import {db} from '@/lib/db';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';

const storyIdSchema=z.string().min(1).max(128);
const likeSchema=z.object({liked:z.boolean()});

function isMissingInteractionTable(error:unknown){
	return error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2021';
}

async function loadStory(storyId:string){
	if(!storyIdSchema.safeParse(storyId).success)return null;
	return db.clientStory.findFirst({
		where:{id:storyId,publicationStatus:'PUBLISHED',consentConfirmed:true,deletedAt:null},
		select:{id:true},
	});
}

async function loadActiveUser(userId:string){
	return db.user.findUnique({where:{id:userId},select:{id:true,role:true,status:true,accountRestricted:true}});
}

export async function GET(_request:Request,{params}:{params:Promise<{storyId:string}>}){
	try{
		const user=await requireUser();
		const {storyId}=await params;
		if(!storyIdSchema.safeParse(storyId).success)return NextResponse.json({error:'Invalid testimonial.'},{status:400});
		const story=await loadStory(storyId);
		if(!story)return NextResponse.json({error:'Testimonial not found.'},{status:404});
		const [like,likeCount]=await Promise.all([
			db.clientStoryLike.findUnique({where:{storyId_userId:{storyId:story.id,userId:user.id}},select:{id:true}}),
			db.clientStoryLike.count({where:{storyId:story.id}}),
		]);
		return NextResponse.json({liked:Boolean(like),likeCount},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Sign in to like testimonials.':'This account cannot like testimonials.'},{status:authStatus});
		if(isMissingInteractionTable(error))return NextResponse.json({error:'Testimonial likes are unavailable until the database interaction migration is applied.'},{status:503});
		console.error('[client-stories] Like state could not be loaded.',{errorCode:error instanceof Prisma.PrismaClientKnownRequestError?error.code:undefined});
		return NextResponse.json({error:'Unable to load testimonial likes.'},{status:503});
	}
}

export async function POST(request:Request,{params}:{params:Promise<{storyId:string}>}){
	try{
		const user=await requireUser();
		const {storyId}=await params;
		if(!storyIdSchema.safeParse(storyId).success)return NextResponse.json({error:'Invalid testimonial.'},{status:400});
		const body=likeSchema.parse(await request.json());
		const account=await loadActiveUser(user.id);
		if(!account||account.role!=='USER'||account.status!=='ACTIVE'||account.accountRestricted){
			return NextResponse.json({error:'This account cannot like testimonials.'},{status:403});
		}
		await distributedRateLimit(`client-story-like-user:${user.id}`,60,60_000);
		const story=await loadStory(storyId);
		if(!story)return NextResponse.json({error:'Testimonial not found.'},{status:404});
		if(body.liked){
			await db.clientStoryLike.upsert({
				where:{storyId_userId:{storyId:story.id,userId:user.id}},
				create:{storyId:story.id,userId:user.id},
				update:{},
			});
		}else{
			await db.clientStoryLike.deleteMany({where:{storyId:story.id,userId:user.id}});
		}
		const likeCount=await db.clientStoryLike.count({where:{storyId:story.id}});
		return NextResponse.json({liked:body.liked,likeCount},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Sign in to like testimonials.':'This account cannot like testimonials.'},{status:authStatus});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Like requests are temporarily limited.'},{status:429});
		if(error instanceof ZodError)return NextResponse.json({error:'Choose a valid like action.'},{status:400});
		if(error instanceof SyntaxError)return NextResponse.json({error:'Invalid like request.'},{status:400});
		if(isMissingInteractionTable(error))return NextResponse.json({error:'Testimonial likes are unavailable until the database interaction migration is applied.'},{status:503});
		console.error('[client-stories] Like update failed.',{errorCode:error instanceof Prisma.PrismaClientKnownRequestError?error.code:undefined});
		return NextResponse.json({error:'Unable to update testimonial likes.'},{status:503});
	}
}
