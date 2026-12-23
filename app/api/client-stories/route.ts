import {NextResponse} from 'next/server';
import {getServerSession} from 'next-auth';
import {authOptions} from '@/lib/auth-options';
import {getPublishedClientStories} from '@/lib/client-stories';

export const dynamic='force-dynamic';

export async function GET(){
	const session=await getServerSession(authOptions);
	const userId=session?.user?.role==='USER'?session.user.id:undefined;
	return NextResponse.json(await getPublishedClientStories(userId),{headers:{'Cache-Control':'no-store'}});
}
