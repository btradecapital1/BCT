import {NextResponse} from 'next/server';
import {ClientStoryCommentStatus,Prisma} from '@prisma/client';
import {z,ZodError} from 'zod';
import {requireAdmin,authFailureStatus} from '@/lib/auth';
import {db} from '@/lib/db';
import {jsonSafe} from '@/lib/serializers';

const moderationSchema=z.object({
	commentId:z.string().min(1),
	status:z.enum([ClientStoryCommentStatus.APPROVED,ClientStoryCommentStatus.REJECTED]),
});

function isMissingInteractionTable(error:unknown){
	return error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2021';
}

export async function GET(){
	try{
		await requireAdmin();
		const comments=await db.clientStoryComment.findMany({
			where:{status:{in:['PENDING','APPROVED','REJECTED']}},
			include:{
				story:{select:{id:true,displayName:true,title:true,publicationStatus:true}},
				user:{select:{id:true,email:true}},
				moderator:{select:{name:true,email:true}},
			},
			orderBy:{createdAt:'desc'},
			take:200,
		});
		return NextResponse.json(jsonSafe({comments}),{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus});
		if(isMissingInteractionTable(error))return NextResponse.json({error:'Testimonial comments are unavailable until the database interaction migration is applied.'},{status:503});
		console.error('[client-stories] Admin comments could not be loaded.',{errorCode:error instanceof Prisma.PrismaClientKnownRequestError?error.code:undefined});
		return NextResponse.json({error:'Unable to load testimonial comments.'},{status:503});
	}
}

export async function PATCH(request:Request){
	try{
		const admin=await requireAdmin();
		const input=moderationSchema.parse(await request.json());
		const result=await db.$transaction(async tx=>{
			const changed=await tx.clientStoryComment.updateMany({
				where:{id:input.commentId,status:'PENDING'},
				data:{status:input.status,moderatedAt:new Date(),moderatedById:admin.id},
			});
			if(changed.count!==1)throw new Error('COMMENT_NOT_PENDING');
			const comment=await tx.clientStoryComment.findUniqueOrThrow({
				where:{id:input.commentId},
				include:{story:{select:{id:true,displayName:true,title:true,publicationStatus:true}},user:{select:{id:true,email:true}},moderator:{select:{name:true,email:true}}},
			});
			await tx.auditLog.create({data:{
				actorId:admin.id,
				action:`CLIENT_STORY_COMMENT_${input.status}`,
				entity:'CLIENT_STORY_COMMENT',
				entityId:comment.id,
				metadata:{storyId:comment.storyId,status:input.status},
			}});
			return comment;
		});
		return NextResponse.json(jsonSafe(result),{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus});
		if(error instanceof ZodError)return NextResponse.json({error:'Invalid comment moderation request.'},{status:400});
		if(error instanceof Error&&error.message==='COMMENT_NOT_PENDING')return NextResponse.json({error:'This comment is no longer awaiting review.'},{status:409});
		if(isMissingInteractionTable(error))return NextResponse.json({error:'Testimonial comments are unavailable until the database interaction migration is applied.'},{status:503});
		console.error('[client-stories] Admin comment moderation failed.',{errorCode:error instanceof Prisma.PrismaClientKnownRequestError?error.code:undefined});
		return NextResponse.json({error:'Unable to moderate this comment.'},{status:503});
	}
}
