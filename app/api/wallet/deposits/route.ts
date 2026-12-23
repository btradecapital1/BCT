import {createHash} from 'node:crypto';
import {NextResponse} from 'next/server';
import {AccountMode,FundingStatus,FundingType,NotificationType,Prisma,WithdrawalDestinationType} from '@prisma/client';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {createPrivateObjectKey,deletePrivateObject,PrivateStorageError,uploadPrivateObject} from '@/lib/private-storage';
import {FundingEvidenceError,maxFundingEvidenceBytes,readBoundedRequestBody,validateFundingEvidence} from '@/lib/funding-evidence';
import {createNotification,notifyActiveAdmins} from '@/lib/notifications';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {readBankDepositInstructions} from '@/lib/bank-deposit-instructions';
import {decryptWithdrawalBeneficiary} from '@/lib/withdrawal-beneficiary';

const schema=z.object({
	instructionsId:z.string().uuid(),
	beneficiaryId:z.string().min(1).max(64),
	depositorName:z.string().trim().min(2).max(120),
	amount:z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/),
	transactionReference:z.string().trim().max(180).optional(),
}).strict();

export async function POST(request:Request){
	let evidenceKey:string|undefined;
	let ownerId:string|undefined;
	try{
		if(!isAllowedMutationOrigin(request))return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		const user=await requireUser();
		ownerId=user.id;
		await distributedRateLimit(`bank-deposit:${user.id}`,10,60*60_000);
		const idempotencyKey=request.headers.get('Idempotency-Key')||'';
		if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))return NextResponse.json({error:'A valid idempotency key is required.'},{status:400});
		if(!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data;'))return NextResponse.json({error:'Submit deposit details and evidence as a multipart upload.'},{status:400});
		const body=await readBoundedRequestBody(request,maxFundingEvidenceBytes+256*1024);
		const form=await new Request(request.url,{method:'POST',headers:{'content-type':request.headers.get('content-type')!},body}).formData();
		const value=(key:string)=>{const entry=form.get(key);return typeof entry==='string'?entry.trim():''};
		const parsed=schema.parse({
			instructionsId:value('instructionsId'),
			beneficiaryId:value('beneficiaryId'),
			depositorName:value('depositorName'),
			amount:value('amount'),
			...(value('transactionReference')?{transactionReference:value('transactionReference')}:{}),
		});
		const file=form.get('evidence');
		if(!(file instanceof File))return NextResponse.json({error:'Upload a payment screenshot or receipt.'},{status:400});
		if(file.size>maxFundingEvidenceBytes)return NextResponse.json({error:'Evidence must be 5 MB or smaller.'},{status:413});
		const bytes=Buffer.from(await file.arrayBuffer());
		const evidence=validateFundingEvidence(file,bytes,{imagesOnly:true});
		const evidenceSha256=createHash('sha256').update(bytes).digest('hex');
		const amount=new Prisma.Decimal(parsed.amount);
		if(amount.lt('0.01'))return NextResponse.json({error:'Enter a deposit amount of at least 0.01 USD.'},{status:400});
		const currentInstructions=await readBankDepositInstructions(key=>db.systemSetting.findUnique({where:{key},select:{value:true}}));
		if(!currentInstructions?.enabled||currentInstructions.id!==parsed.instructionsId)return NextResponse.json({error:'The selected bank destination is no longer active. Refresh the deposit form.'},{status:409});
		evidenceKey=createPrivateObjectKey('receipt',user.id,evidence.contentType);
		await uploadPrivateObject('receipt',user.id,evidenceKey,bytes,evidence.contentType);
		const requestIdempotencyKey=`BANK-DEPOSIT:${user.id}:${idempotencyKey}`;
		const result=await db.$transaction(async tx=>{
			const activeUser=await tx.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,depositEnabled:true}});
			if(!activeUser||activeUser.status!=='ACTIVE'||activeUser.accountMode!==AccountMode.REAL||!activeUser.depositEnabled)throw new Error('DEPOSITS_DISABLED');
			const duplicate=await tx.fundingRequest.findUnique({where:{idempotencyKey:requestIdempotencyKey}});
			if(duplicate){
				let originalDestinationId='';
				try{originalDestinationId=JSON.parse(duplicate.destinationInfo||'{}').instructionsId||''}
				catch{throw new Error('IDEMPOTENCY_KEY_REUSED')}
				const submissionAudit=await tx.auditLog.findFirst({where:{entity:'FUNDING',entityId:duplicate.id,action:'FUNDING_SUBMITTED'},select:{metadata:true}});
				const submissionMetadata=submissionAudit?.metadata&&typeof submissionAudit.metadata==='object'&&!Array.isArray(submissionAudit.metadata)?submissionAudit.metadata as Record<string,unknown>:{};
				let originalSourceBeneficiaryId='';
				try{originalSourceBeneficiaryId=JSON.parse(duplicate.destinationInfo||'{}').sourceBeneficiaryId||''}
				catch{}
				if(duplicate.userId!==user.id||duplicate.type!==FundingType.DEPOSIT||duplicate.method!=='Bank Deposit'||duplicate.currency!=='USD'||!duplicate.amount.equals(amount)||duplicate.senderInfo!==parsed.depositorName||duplicate.transactionReference!==(parsed.transactionReference||null)||originalDestinationId!==parsed.instructionsId||originalSourceBeneficiaryId!==parsed.beneficiaryId||submissionMetadata.evidenceSha256!==evidenceSha256)throw new Error('IDEMPOTENCY_KEY_REUSED');
				return {request:duplicate,replayed:true};
			}
			const activeInstructions=await readBankDepositInstructions(key=>tx.systemSetting.findUnique({where:{key},select:{value:true}}));
			if(!activeInstructions?.enabled||activeInstructions.id!==parsed.instructionsId)throw new Error('DEPOSIT_DESTINATION_CHANGED');
			const beneficiary=await tx.withdrawalDestination.findFirst({where:{id:parsed.beneficiaryId,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.BANK_TRANSFER},select:{ciphertext:true,iv:true,authTag:true,nickname:true}});
			if(!beneficiary)throw new Error('BANK_DEPOSIT_BENEFICIARY_UNAVAILABLE');
			const beneficiaryDetails=decryptWithdrawalBeneficiary(beneficiary);
			if(parsed.transactionReference){
				await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('aurevia:funding-reference:' || lower(btrim(${parsed.transactionReference}))))`;
				const referenceInUse=await tx.fundingRequest.findFirst({where:{accountMode:AccountMode.REAL,type:FundingType.DEPOSIT,currency:'USD',transactionReference:{equals:parsed.transactionReference,mode:'insensitive'}},select:{id:true}});
				if(referenceInUse)throw new Error('DEPOSIT_REFERENCE_ALREADY_USED');
			}
			const requestRow=await tx.fundingRequest.create({data:{
				userId:user.id,
				type:FundingType.DEPOSIT,
				method:'Bank Deposit',
				amount,
				currency:'USD',
				status:FundingStatus.PENDING_REVIEW,
				accountMode:AccountMode.REAL,
				idempotencyKey:requestIdempotencyKey,
				transactionReference:parsed.transactionReference||null,
				senderInfo:parsed.depositorName,
				destinationInfo:JSON.stringify({
					instructionsId:activeInstructions.id,
					bankName:activeInstructions.bankName,
					accountName:activeInstructions.accountName,
					accountNumber:activeInstructions.accountNumber,
					paymentEmail:activeInstructions.paymentEmail||null,
					currency:activeInstructions.currency,
					sourceBeneficiaryId:parsed.beneficiaryId,
					sourceBeneficiaryNickname:beneficiary.nickname,
					sourceBeneficiary:beneficiaryDetails,
				}),
				note:null,
				receiptKey:evidenceKey,
			}});
			await tx.auditLog.create({data:{actorId:user.id,action:'FUNDING_SUBMITTED',entity:'FUNDING',entityId:requestRow.id,metadata:{type:requestRow.type,accountMode:requestRow.accountMode,currency:requestRow.currency,amount:requestRow.amount.toString(),method:'Bank Deposit',instructionsId:activeInstructions.id,evidenceType:evidence.contentType,evidenceBytes:bytes.length,evidenceSha256,status:requestRow.status}}});
			await createNotification(tx,{userId:user.id,type:NotificationType.DEPOSIT,title:'Bank deposit submitted',message:`Your ${amount.toFixed(2)} USD bank deposit request and payment evidence are awaiting administrator review. No wallet balance has been credited.`,dedupeKey:`funding:${requestRow.id}:submitted`,relatedEntity:'FUNDING',relatedId:requestRow.id,actionUrl:`/wallet/transactions/${requestRow.id}`});
			await notifyActiveAdmins(tx,{type:NotificationType.DEPOSIT,title:'Bank deposit awaiting review',message:`A bank deposit request for ${amount.toFixed(2)} USD with private payment evidence awaits review.`,dedupeKey:`funding:${requestRow.id}:admin`,relatedEntity:'FUNDING',relatedId:requestRow.id,actionUrl:'/admin/payments?type=DEPOSIT'});
			return {request:requestRow,replayed:false};
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});
		if(result.replayed){
			await deletePrivateObject('receipt',user.id,evidenceKey);
			evidenceKey=undefined;
		}else evidenceKey=undefined;
		const {receiptKey,...safeRequest}=result.request;
		return NextResponse.json({...safeRequest,hasReceipt:Boolean(receiptKey),reference:result.request.id,replayed:result.replayed},{status:result.replayed?200:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(evidenceKey&&ownerId)await deletePrivateObject('receipt',ownerId,evidenceKey);
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus});
		if(error instanceof ZodError)return NextResponse.json({error:'Check the depositor name, amount, destination, and transaction reference.'},{status:400});
		if(error instanceof FundingEvidenceError)return NextResponse.json({error:error.message},{status:error.status});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		if(error instanceof Error&&error.message==='DEPOSITS_DISABLED')return NextResponse.json({error:'Bank deposits are unavailable for this account.'},{status:403});
		if(error instanceof Error&&error.message==='DEPOSIT_DESTINATION_CHANGED')return NextResponse.json({error:'The selected bank destination changed. Refresh and try again.'},{status:409});
		if(error instanceof Error&&error.message==='BANK_DEPOSIT_BENEFICIARY_UNAVAILABLE')return NextResponse.json({error:'The selected source bank beneficiary is unavailable.'},{status:404});
		if(error instanceof Error&&error.message==='DEPOSIT_REFERENCE_ALREADY_USED')return NextResponse.json({error:'This transaction reference has already been submitted.'},{status:409});
		if(error instanceof Error&&error.message==='IDEMPOTENCY_KEY_REUSED')return NextResponse.json({error:'This request key was already used for a different deposit.'},{status:409});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many deposit submissions. Try again later.'},{status:429});
		if(error&&typeof error==='object'&&'code'in error&&['P2002','P2034'].includes(String(error.code)))return NextResponse.json({error:'This deposit was already submitted or the account changed. Refresh before retrying.'},{status:409});
		if(error instanceof Error&&error.message==='BANK_DEPOSIT_CONFIGURATION_INVALID')return NextResponse.json({error:'Bank deposit instructions are invalid. Contact an administrator.'},{status:503});
		console.error('[bank-deposit] Submission failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to submit the bank deposit for review.'},{status:503});
	}
}
