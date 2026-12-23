import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {assertActiveBankAdmin} from '@/lib/platform-bank';
import {bankDepositInstructionsKey,bankDepositInstructionsSchema,readBankDepositInstructions} from '@/lib/bank-deposit-instructions';
import {isAllowedMutationOrigin} from '@/lib/request-security';

const inputSchema=bankDepositInstructionsSchema.omit({id:true}).extend({id:z.string().uuid().optional()}).strict();

export async function GET(){
	try{
		await requireAdmin();
		const instructions=await readBankDepositInstructions(key=>db.systemSetting.findUnique({where:{key},select:{value:true}}));
		return NextResponse.json({instructions},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		return NextResponse.json({error:'Unable to load bank deposit instructions.'},{status:503});
	}
}

export async function PUT(request:Request){
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const admin=await requireAdmin();
		const input=inputSchema.parse(await request.json());
		const current=await readBankDepositInstructions(key=>db.systemSetting.findUnique({where:{key},select:{value:true}}));
		const instructions=bankDepositInstructionsSchema.parse({...input,id:input.id||current?.id||crypto.randomUUID()});
		const saved=await db.$transaction(async tx=>{
			await assertActiveBankAdmin(tx,admin.id);
			const setting=await tx.systemSetting.upsert({
				where:{key:bankDepositInstructionsKey},
				update:{value:JSON.stringify(instructions)},
				create:{key:bankDepositInstructionsKey,value:JSON.stringify(instructions)},
			});
			await tx.auditLog.create({data:{
				actorId:admin.id,
				action:'BANK_DEPOSIT_INSTRUCTIONS_UPDATED',
				entity:'SYSTEM_SETTING',
				entityId:bankDepositInstructionsKey,
				metadata:{enabled:instructions.enabled,bankName:instructions.bankName,currency:instructions.currency,paymentEmailConfigured:Boolean(instructions.paymentEmail)},
			}});
			return setting;
		});
		return NextResponse.json({instructions:JSON.parse(saved.value)},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Enter valid receiving bank details and USD deposit instructions.'},{status:400});
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof Error&&error.message==='ADMIN_ACCOUNT_REQUIRED')return NextResponse.json({error:'An active administrator account is required.'},{status:403});
		console.error('[admin-deposit-instructions] Unable to update receiving instructions.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to save receiving bank instructions.'},{status:503});
	}
}
