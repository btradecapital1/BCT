import {NextResponse} from 'next/server';
import {Prisma} from '@prisma/client';
import {getServerSession} from 'next-auth';
import {z,ZodError} from 'zod';
import {authOptions} from '@/lib/auth-options';
import {requireUser,authFailureStatus} from '@/lib/auth';
import {db} from '@/lib/db';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {trustedProxyClientIp} from '@/lib/request-ip';

const storyIdSchema=z.string().min(1).max(128);
const commentSchema=z.object({
	content:z.string().trim().min(1).max(1000).refine(value=>!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)),
});

function isMissingInteractionTable(error:unknown){
	return error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2021';
}

export async function GET(_request:Request,{params}:{params:Promise<{storyId:string}>}){
	try{
		const {storyId}=await params;
		if(!storyIdSchema.safeParse(storyId).success)return NextResponse.json({error:'Invalid testimonial.'},{status:400});
		const story=await db.clientStory.findFirst({
			where:{id:storyId,publicationStatus:'PUBLISHED',consentConfirmed:true,deletedAt:null},
			select:{id:true},
		});
		if(!story)return NextResponse.json({error:'Testimonial not found.'},{status:404});
		const session=await getServerSession(authOptions);
		const currentUserId=session?.user?.role==='USER'?session.user.id:null;
		const where=currentUserId
			?{storyId:story.id,OR:[{status:'APPROVED' as const},{userId:currentUserId,status:{in:['PENDING' as const,'REJECTED' as const]}}]}
			:{storyId:story.id,status:'APPROVED' as const};
		const [comments,commentCount]=await Promise.all([
			db.clientStoryComment.findMany({
				where,
				select:{id:true,userId:true,content:true,status:true,createdAt:true},
				orderBy:{createdAt:'desc'},
				take:50,
			}),
			db.clientStoryComment.count({where:{storyId:story.id,status:'APPROVED'}}),
		]);
		return NextResponse.json({
			comments:comments.map(({userId,status,...comment})=>({
				...comment,
				status,
				authorLabel:userId===currentUserId?'You':'BtradeCapital member',
				canDelete:Boolean(currentUserId&&userId===currentUserId),
			})),
			commentCount,
		},{
			headers:{'Cache-Control':'private, no-store'},
		});
	}catch(error){
		if(isMissingInteractionTable(error)){
			return NextResponse.json({error:'Testimonial comments are unavailable until the database interaction migration is applied.'},{status:503});
		}
		console.error('[client-stories] Approved comments could not be loaded.',{errorCode:error instanceof Prisma.PrismaClientKnownRequestError?error.code:undefined});
		return NextResponse.json({error:'Unable to load testimonial comments.'},{status:503});
	}
}

export async function POST(request:Request,{params}:{params:Promise<{storyId:string}>}){
	try{
		const user=await requireUser();
		const {storyId}=await params;
		if(!storyIdSchema.safeParse(storyId).success)return NextResponse.json({error:'Invalid testimonial.'},{status:400});
		let body:unknown;
		try{body=await request.json();}
		catch{return NextResponse.json({error:'Invalid comment request.'},{status:400});}
		const {content}=commentSchema.parse(body);
		const account=await db.user.findUnique({where:{id:user.id},select:{id:true,role:true,status:true,accountRestricted:true}});
		if(!account||account.role!=='USER'||account.status!=='ACTIVE'||account.accountRestricted){
			return NextResponse.json({error:'This account cannot submit testimonial comments.'},{status:403});
		}
		await distributedRateLimit(`client-story-comment-user:${user.id}`,3,60*60_000);
		await distributedRateLimit(`client-story-comment-ip:${trustedProxyClientIp(request)||'unknown'}`,12,60*60_000);
		const story=await db.clientStory.findFirst({
			where:{id:storyId,publicationStatus:'PUBLISHED',consentConfirmed:true,deletedAt:null},
			select:{id:true},
		});
		if(!story)return NextResponse.json({error:'Testimonial not found.'},{status:404});
		const comment=await db.clientStoryComment.create({
			data:{storyId:story.id,userId:user.id,content,status:'PENDING'},
			select:{id:true,content:true,createdAt:true,status:true},
		});
		const commentCount=await db.clientStoryComment.count({where:{storyId:story.id,status:'APPROVED'}});
		return NextResponse.json({
			comment:{...comment,authorLabel:'You',canDelete:true},
			commentCount,
			message:'Your comment was submitted for administrator review.',
		},{
			status:201,
			headers:{'Cache-Control':'private, no-store'},
		});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Sign in to comment.':'This account cannot submit testimonial comments.'},{status:authStatus});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Comment requests are temporarily limited.'},{status:429});
		if(error instanceof ZodError)return NextResponse.json({error:'Comments must contain 1–1000 characters of plain text.'},{status:400});
		if(isMissingInteractionTable(error))return NextResponse.json({error:'Testimonial comments are unavailable until the database interaction migration is applied.'},{status:503});
		console.error('[client-stories] Comment submission failed.',{errorCode:error instanceof Prisma.PrismaClientKnownRequestError?error.code:undefined});
		return NextResponse.json({error:'Unable to submit your testimonial comment.'},{status:503});
	}
}
