import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {GET as getStoryLike,POST as setStoryLike} from '@/app/api/client-stories/[storyId]/likes/route';

const storyIdSchema=z.string().min(1).max(128);
const postSchema=z.object({storyId:storyIdSchema});

function getStoryId(request:Request){
	const storyId=new URL(request.url).searchParams.get('storyId');
	return storyIdSchema.safeParse(storyId);
}

export async function GET(request:Request){
	const parsed=getStoryId(request);
	if(!parsed.success)return NextResponse.json({error:'A valid storyId is required.'},{status:400});
	return getStoryLike(request,{params:Promise.resolve({storyId:parsed.data})});
}

export async function POST(request:Request){
	try{
		const {storyId}=postSchema.parse(await request.json());
		const likeRequest=new Request(request.url,{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({liked:true}),
		});
		return setStoryLike(likeRequest,{params:Promise.resolve({storyId})});
	}catch(error){
		if(error instanceof ZodError||error instanceof SyntaxError){
			return NextResponse.json({error:'A valid storyId is required.'},{status:400});
		}
		throw error;
	}
}

export async function DELETE(request:Request){
	const parsed=getStoryId(request);
	if(!parsed.success)return NextResponse.json({error:'A valid storyId is required.'},{status:400});
	const unlikeRequest=new Request(request.url,{
		method:'POST',
		headers:{'content-type':'application/json'},
		body:JSON.stringify({liked:false}),
	});
	return setStoryLike(unlikeRequest,{params:Promise.resolve({storyId:parsed.data})});
}
