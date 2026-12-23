import {NextResponse} from 'next/server';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';

export const dynamic='force-dynamic';

export async function GET(){
	try{
		const user=await requireUser();
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
		if(!account||account.status!=='ACTIVE')return NextResponse.json({error:'Unauthorized'},{status:401});
		const modeWhere={userId:user.id,OR:[{accountMode:account.accountMode},{accountMode:null}]};
		const [unreadCount,latestUnread]=await Promise.all([
			db.notification.count({where:{...modeWhere,isRead:false,archivedAt:null}}),
			db.notification.findFirst({where:{...modeWhere,isRead:false,archivedAt:null},orderBy:{createdAt:'desc'},select:{createdAt:true}}),
		]);
		return NextResponse.json({unreadCount,latestUnreadAt:latestUnread?.createdAt??null},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		console.error('Unread notification status failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unread notification status is temporarily unavailable.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
