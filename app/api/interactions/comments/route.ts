import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {GET as getStoryComments,POST as createStoryComment} from '@/app/api/client-stories/[storyId]/comments/route';

const storyIdSchema=z.string().min(1).max(128);
const postSchema=z.object({storyId:storyIdSchema,content:z.unknown()});

function getStoryId(request:Request){
	const storyId=new URL(request.url).searchParams.get('storyId');
	return storyIdSchema.safeParse(storyId);
}

export async function GET(request:Request){
	const parsed=getStoryId(request);
	if(!parsed.success)return NextResponse.json({error:'A valid storyId is required.'},{status:400});
	return getStoryComments(request,{params:Promise.resolve({storyId:parsed.data})});
}

export async function POST(request:Request){
	try{
		const {storyId,content}=postSchema.parse(await request.json());
		const commentRequest=new Request(request.url,{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({content}),
		});
		return createStoryComment(commentRequest,{params:Promise.resolve({storyId})});
	}catch(error){
		if(error instanceof ZodError||error instanceof SyntaxError){
			return NextResponse.json({error:'A valid storyId and comment are required.'},{status:400});
		}
		throw error;
	}
}
