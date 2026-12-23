import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {ADMIN_DASHBOARD_ACTIVITY_VISIBLE_SETTING} from '@/lib/admin-dashboard-settings';

export const dynamic='force-dynamic';

const itemVisibilitySchema=z.object({
	auditLogId:z.string().min(1).max(128),
	hidden:z.boolean(),
});
const dashboardVisibilitySchema=z.object({dashboardVisible:z.boolean()});

export async function POST(request:Request){
	try{
		const admin=await requireAdmin();
		const input=await request.json();
		const dashboardVisibility=dashboardVisibilitySchema.safeParse(input);
		if(dashboardVisibility.success){
			const {dashboardVisible}=dashboardVisibility.data;
			await db.$transaction(async tx=>{
				await tx.systemSetting.upsert({
					where:{key:ADMIN_DASHBOARD_ACTIVITY_VISIBLE_SETTING},
					create:{key:ADMIN_DASHBOARD_ACTIVITY_VISIBLE_SETTING,value:String(dashboardVisible)},
					update:{value:String(dashboardVisible)},
				});
				await tx.auditLog.create({data:{
					actorId:admin.id,
					action:'ADMIN_DASHBOARD_ACTIVITY_VISIBILITY_CHANGED',
					entity:'SYSTEM_SETTING',
					entityId:ADMIN_DASHBOARD_ACTIVITY_VISIBLE_SETTING,
					metadata:{dashboardVisible},
				}});
			});
			return NextResponse.json({dashboardVisible});
		}
		const {auditLogId,hidden}=itemVisibilitySchema.parse(input);
		const auditLog=await db.auditLog.findUnique({where:{id:auditLogId},select:{id:true}});
		if(!auditLog)return NextResponse.json({error:'Activity record not found.'},{status:404});
		if(hidden){
			await db.adminDashboardActivityDismissal.upsert({
				where:{auditLogId},
				create:{auditLogId,hiddenById:admin.id},
				update:{hiddenById:admin.id,hiddenAt:new Date(),restoredById:null,restoredAt:null},
			});
		}else{
			await db.adminDashboardActivityDismissal.updateMany({
				where:{auditLogId,restoredAt:null},
				data:{restoredAt:new Date(),restoredById:admin.id},
			});
		}
		return NextResponse.json({auditLogId,hidden});
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'A valid activity record or dashboard visibility state is required.'},{status:400});
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		console.error(`Admin activity visibility update failed (${error instanceof Error?error.name:'UnknownError'}).`);
		return NextResponse.json({error:'Unable to update activity visibility.'},{status:500});
	}
}
