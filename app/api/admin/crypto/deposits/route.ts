import {NextResponse} from 'next/server';
import {AccountMode,CryptoDepositStatus,FundingStatus,FundingType,NotificationType,Prisma} from '@prisma/client';
import {z,ZodError} from 'zod';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {assertActiveBankAdmin} from '@/lib/platform-bank';
import {ensureSystemAccount,ensureUserLedger,postGrossCreditWithFee,balance,roundUsdAmount} from '@/lib/ledger';
import {COMMUNITY_FINANCE_POLICY} from '@/lib/community-finance-policy';
import {createNotification} from '@/lib/notifications';
import {isCryptoAutoCreditEnabled} from '@/lib/crypto-deposit';

const queryStatus=z.enum(['SUBMITTED','PENDING_VERIFICATION','CONFIRMING','VERIFIED','CREDITED','REJECTED','FAILED','MANUAL_REVIEW']).optional();
const finalStatuses:CryptoDepositStatus[]=[CryptoDepositStatus.CREDITED,CryptoDepositStatus.REJECTED,CryptoDepositStatus.FAILED];
const creditEligibleStatuses=new Set<CryptoDepositStatus>([CryptoDepositStatus.MANUAL_REVIEW,CryptoDepositStatus.CONFIRMING,CryptoDepositStatus.VERIFIED]);
const actionSchema=z.discriminatedUnion('action',[
	z.object({action:z.literal('MARK_MANUAL_REVIEW'),id:z.string().min(1),confirmations:z.number().int().min(0).max(1000).optional(),note:z.string().trim().min(3).max(500)}).strict(),
	z.object({action:z.literal('MARK_CONFIRMED'),id:z.string().min(1),confirmations:z.number().int().min(0).max(1000),note:z.string().trim().min(3).max(500)}).strict(),
	z.object({action:z.literal('INITIATE_APPROVAL'),id:z.string().min(1),creditedUsdAmount:z.number().finite().positive().max(100000000),confirmations:z.number().int().min(0).max(1000).optional(),note:z.string().trim().min(3).max(500)}).strict(),
	z.object({action:z.literal('APPROVE_CREDIT'),id:z.string().min(1),creditedUsdAmount:z.number().finite().positive().max(100000000).optional(),note:z.string().trim().min(3).max(500)}).strict(),
	z.object({action:z.literal('REJECT'),id:z.string().min(1),reason:z.string().trim().min(3).max(500)}).strict(),
	z.object({action:z.literal('FAIL'),id:z.string().min(1),reason:z.string().trim().min(3).max(500)}).strict(),
]);

export async function GET(request:Request){
	try{
		await requireAdmin();
		const status=queryStatus.parse(new URL(request.url).searchParams.get('status')||undefined);
		const deposits=await db.cryptoDeposit.findMany({
			where:status?{status:status as CryptoDepositStatus}:{},
			orderBy:{createdAt:'desc'},take:200,
			include:{user:{select:{id:true,name:true,email:true,aureviaExchangeId:true,accountMode:true,status:true}},addressRecord:{select:{displayName:true,status:true,minimumAmount:true,requiredConfirmations:true}},approvalInitiatedBy:{select:{id:true,name:true,email:true}},reviewedBy:{select:{id:true,name:true,email:true}},creditedBy:{select:{id:true,name:true,email:true}}},
		});
		const history=deposits.length?await db.auditLog.findMany({
			where:{entity:'CRYPTO_DEPOSIT',entityId:{in:deposits.map(deposit=>deposit.id)},action:{startsWith:'CRYPTO_DEPOSIT_'}},
			orderBy:{createdAt:'asc'},
			select:{entityId:true,action:true,createdAt:true,metadata:true,actor:{select:{id:true,name:true,email:true}}},
		}):[];
		const historyByDeposit=new Map<string,typeof history>();
		for(const entry of history){
			if(!entry.entityId)continue;
			const entries=historyByDeposit.get(entry.entityId)||[];
			entries.push(entry);
			historyByDeposit.set(entry.entityId,entries);
		}
		return NextResponse.json({deposits:deposits.map(({evidenceKey,...deposit})=>({...deposit,hasEvidence:Boolean(evidenceKey),reviewHistory:historyByDeposit.get(deposit.id)||[]}))},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Invalid deposit status.'},{status:400});
		return NextResponse.json({error:error instanceof Error&&error.message==='UNAUTHORIZED'?'Unauthorized':'Forbidden'},{status:error instanceof Error&&error.message==='UNAUTHORIZED'?401:403});
	}
}

export async function PATCH(request:Request){
	try{
		if(isCryptoAutoCreditEnabled())return NextResponse.json({error:'Automatic crypto deposit crediting is disabled.'},{status:403});
		const admin=await requireAdmin();
		const input=actionSchema.parse(await request.json());
		const result=await db.$transaction(async tx=>{
			await assertActiveBankAdmin(tx,admin.id);
			const current=await tx.cryptoDeposit.findUnique({where:{id:input.id}});
			if(!current)return null;
			if(input.action==='REJECT'||input.action==='FAIL'){
				if(finalStatuses.includes(current.status))throw new Error('CRYPTO_DEPOSIT_FINAL');
				const changed=await tx.cryptoDeposit.update({where:{id:current.id},data:{status:input.action==='REJECT'?CryptoDepositStatus.REJECTED:CryptoDepositStatus.FAILED,adminNote:input.reason,rejectedAt:new Date(),reviewedById:admin.id}});
				await tx.auditLog.create({data:{actorId:admin.id,action:`CRYPTO_DEPOSIT_${input.action}`,entity:'CRYPTO_DEPOSIT',entityId:changed.id,metadata:{reason:input.reason,status:changed.status,automaticBlockchainVerification:false}}});
				await createNotification(tx,{userId:changed.userId,type:NotificationType.DEPOSIT,title:`Crypto deposit ${input.action==='REJECT'?'rejected':'failed'}`,message:`Your submitted crypto deposit was ${input.action==='REJECT'?'rejected':'failed'} after BtradeCapital manual review. No wallet balance was changed. ${input.reason}`,dedupeKey:`crypto-deposit:${changed.id}:${input.action.toLowerCase()}`,relatedEntity:'CRYPTO_DEPOSIT',relatedId:changed.id,actionUrl:'/wallet?action=DEPOSIT'});
				return changed;
			}
			if(finalStatuses.includes(current.status))throw new Error('CRYPTO_DEPOSIT_FINAL');
			if((input.action==='INITIATE_APPROVAL'||input.action==='APPROVE_CREDIT')&&!creditEligibleStatuses.has(current.status)){
				throw new Error('CRYPTO_DEPOSIT_NOT_VERIFIED');
			}
			if(input.action==='MARK_MANUAL_REVIEW'||input.action==='MARK_CONFIRMED'){
				const status=input.action==='MARK_MANUAL_REVIEW'?CryptoDepositStatus.MANUAL_REVIEW:CryptoDepositStatus.CONFIRMING;
				const confirmations=input.confirmations??current.confirmations;
				const changed=await tx.cryptoDeposit.update({where:{id:current.id},data:{status,confirmations,adminNote:input.note,reviewedById:admin.id}});
				await tx.auditLog.create({data:{actorId:admin.id,action:'CRYPTO_DEPOSIT_MANUAL_REVIEW_UPDATED',entity:'CRYPTO_DEPOSIT',entityId:changed.id,metadata:{status,confirmations,reason:input.note,automaticBlockchainVerification:false,independentlyVerifiedByAdmin:true}}});
				return changed;
			}
			if(input.action==='INITIATE_APPROVAL'||input.action==='APPROVE_CREDIT'){
				if(!current.evidenceKey)throw new Error('CRYPTO_DEPOSIT_EVIDENCE_REQUIRED');
				const approvalLock=await tx.cryptoDeposit.updateMany({where:{id:current.id,status:{in:[CryptoDepositStatus.MANUAL_REVIEW,CryptoDepositStatus.CONFIRMING,CryptoDepositStatus.VERIFIED]},ledgerTransactionId:null},data:{approvalInitiatedById:admin.id,reviewedById:admin.id}});
				if(approvalLock.count!==1)throw new Error('CRYPTO_DEPOSIT_ALREADY_REVIEWED');
				const gross=roundUsdAmount(input.creditedUsdAmount??(current.creditedUsdAmount??new Prisma.Decimal(0)).plus(current.feeUsdAmount??new Prisma.Decimal(0)));
				const fee=roundUsdAmount(gross.times(COMMUNITY_FINANCE_POLICY.depositFeePercent).div(100));
				const net=roundUsdAmount(gross.minus(fee));
				if(net.lte(0)||fee.lt(0)||!roundUsdAmount(gross.minus(fee)).equals(net))throw new Error('CRYPTO_DEPOSIT_CREDIT_INVALID');
				const account=await ensureUserLedger(tx,current.userId,AccountMode.REAL,'USD');
				const previousBalance=await balance(tx,account.id,'USD');
				const clearing=await ensureSystemAccount(tx,'SYSTEM:INTERNAL_CRYPTO_DEPOSIT:REAL:USD','Internal BtradeCapital crypto deposit clearing','USD',AccountMode.REAL);
				const feeAccount=await ensureSystemAccount(tx,'SYSTEM:INTERNAL_DEPOSIT_FEE:REAL:USD','Internal BtradeCapital deposit fee revenue','USD',AccountMode.REAL);
				const ledgerReference=`CRYPTO_DEPOSIT:${current.id}:CREDITED`;
				await postGrossCreditWithFee(tx,{reference:ledgerReference,description:'Administrator-manually-approved internal crypto deposit net of the deposit fee',clearingAccountId:clearing.id,userAccountId:account.id,feeAccountId:feeAccount.id,grossAmount:gross,creditedAmount:net,feeAmount:fee});
				const ledger=await tx.ledgerTransaction.findUnique({where:{reference:ledgerReference}});
				if(!ledger)throw new Error('CRYPTO_DEPOSIT_LEDGER_MISSING');
				const changed=await tx.cryptoDeposit.update({where:{id:current.id},data:{status:CryptoDepositStatus.CREDITED,approvalInitiatedById:current.approvalInitiatedById??admin.id,reviewedById:admin.id,confirmations:'confirmations'in input?input.confirmations??current.confirmations:current.confirmations,creditedUsdAmount:net,feeUsdAmount:fee,feePercent:COMMUNITY_FINANCE_POLICY.depositFeePercent,adminNote:input.note,verifiedAt:current.verifiedAt??new Date(),creditedById:admin.id,creditedAt:new Date(),ledgerTransactionId:ledger.id}});
				await tx.fundingRequest.create({data:{userId:current.userId,type:FundingType.DEPOSIT,method:'Internal crypto deposit - manual administrator review',amount:gross,creditedAmount:net,feeAmount:fee,feePercent:COMMUNITY_FINANCE_POLICY.depositFeePercent,creditedCurrency:'USD',currency:'USD',status:FundingStatus.COMPLETED,accountMode:AccountMode.REAL,idempotencyKey:`crypto-deposit:${current.id}`,transactionReference:current.transactionHash,referenceInfo:current.submittedMemo,network:current.network,note:'Manual review credit; no automatic blockchain verification or external settlement.',adminNote:input.note,reviewedAt:new Date(),verifiedAt:new Date(),settlementReference:ledgerReference}});
				const resultingBalance=await balance(tx,account.id,'USD');
				await tx.auditLog.create({data:{actorId:admin.id,action:'CRYPTO_DEPOSIT_CREDITED',entity:'CRYPTO_DEPOSIT',entityId:changed.id,metadata:{grossUsd:gross.toString(),netUsd:net.toString(),feeUsd:fee.toString(),previousBalance:previousBalance.toString(),resultingBalance:resultingBalance.toString(),ledgerTransactionReference:ledgerReference,approvalInitiatedById:current.approvalInitiatedById??admin.id,creditedById:admin.id,automaticBlockchainVerification:false,externalSettlement:false}}});
				await createNotification(tx,{userId:changed.userId,type:NotificationType.DEPOSIT,title:'Crypto deposit credited internally',message:`${net.toFixed(2)} USD was credited to your Real BtradeCapital balance after administrator manual review. This is an internal ledger credit; no external blockchain or bank settlement was performed.`,dedupeKey:`crypto-deposit:${changed.id}:credited`,relatedEntity:'CRYPTO_DEPOSIT',relatedId:changed.id,actionUrl:'/wallet?action=DEPOSIT'});
				return changed;
			}
			throw new Error('CRYPTO_DEPOSIT_ACTION_INVALID');
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:20_000});
		if(!result)return NextResponse.json({error:'Crypto deposit not found.'},{status:404});
		return NextResponse.json({deposit:result},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Invalid crypto deposit review details.'},{status:400});
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof Error&&error.message==='ADMIN_ACCOUNT_REQUIRED')return NextResponse.json({error:'An active administrator account is required.'},{status:403});
		if(error instanceof Error&&error.message==='CRYPTO_DEPOSIT_FINAL')return NextResponse.json({error:'This crypto deposit is already in a final state.'},{status:409});
		if(error instanceof Error&&error.message==='CRYPTO_DEPOSIT_ALREADY_REVIEWED')return NextResponse.json({error:'This crypto deposit approval is already being processed or completed.'},{status:409});
		if(error instanceof Error&&error.message==='CRYPTO_DEPOSIT_NOT_VERIFIED')return NextResponse.json({error:'Place the submission in manual review or record its confirmations before crediting.'},{status:409});
		if(error instanceof Error&&error.message==='CRYPTO_DEPOSIT_EVIDENCE_REQUIRED')return NextResponse.json({error:'Payment evidence is required for administrator review; it does not replace independent transaction verification.'},{status:409});
		if(error instanceof Error&&error.message==='CRYPTO_DEPOSIT_CREDIT_INVALID')return NextResponse.json({error:'The administrator-entered crypto credit allocation is invalid.'},{status:409});
		if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2002')return NextResponse.json({error:'This deposit credit was already recorded.'},{status:409});
		return NextResponse.json({error:'Unable to review the crypto deposit.'},{status:400});
	}
}
