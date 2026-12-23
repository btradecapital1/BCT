import {NextResponse} from 'next/server';
import {Prisma} from '@prisma/client';
import {getServerSession} from 'next-auth';
import {z,ZodError} from 'zod';
import {authOptions} from '@/lib/auth-options';
import {requireAdmin,requireUser,authFailureStatus} from '@/lib/auth';
import {db} from '@/lib/db';

const idSchema=z.string().min(1).max(128);

function isMissingInteractionTable(error:unknown){
	return error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2021';
}

export async function DELETE(_request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const session=await getServerSession(authOptions);
		const isAdmin=session?.user?.role==='ADMIN';
		const actor=isAdmin?await requireAdmin():await requireUser();
		const {id}=await params;
		if(!idSchema.safeParse(id).success)return NextResponse.json({error:'Invalid comment.'},{status:400});

		const candidate=await db.clientStoryComment.findUnique({
			where:{id},
			select:{id:true,userId:true,storyId:true,status:true},
		});
		if(!candidate)return NextResponse.json({error:'Comment not found.'},{status:404});
		if(!isAdmin&&candidate.userId!==actor.id)return NextResponse.json({error:'You can only delete your own comments.'},{status:403});

		const deleted=await db.$transaction(async tx=>{
			const result=await tx.clientStoryComment.deleteMany({where:isAdmin?{id}:{id,userId:actor.id}});
			if(result.count!==1)return false;
			if(isAdmin){
				await tx.auditLog.create({data:{
					actorId:actor.id,
					action:'CLIENT_STORY_COMMENT_DELETED',
					entity:'CLIENT_STORY_COMMENT',
					entityId:id,
					metadata:{storyId:candidate.storyId,status:candidate.status},
				}});
			}
			return true;
		});
		if(!deleted)return NextResponse.json({error:'Comment not found.'},{status:404});

		const commentCount=await db.clientStoryComment.count({where:{storyId:candidate.storyId,status:'APPROVED'}});
		return NextResponse.json({deleted:true,commentCount},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Sign in to delete comments.':'Unable to delete this comment.'},{status:authStatus});
		if(error instanceof ZodError)return NextResponse.json({error:'Invalid comment.'},{status:400});
		if(isMissingInteractionTable(error))return NextResponse.json({error:'Comments are unavailable until the database interaction migration is applied.'},{status:503});
		console.error('[interactions] Comment deletion failed.',{errorCode:error instanceof Prisma.PrismaClientKnownRequestError?error.code:undefined});
		return NextResponse.json({error:'Unable to delete this comment.'},{status:503});
	}
}
