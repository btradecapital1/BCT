import {NextResponse} from 'next/server';
import {AccountMode,BankAccountStatus,FundingStatus,FundingType,NotificationType,Prisma} from '@prisma/client';
import {z,ZodError} from 'zod';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {balance,ensureSystemAccount,ensureUserLedger,postWithdrawalDebitWithFee,postWithdrawalRefund} from '@/lib/ledger';
import {createNotification} from '@/lib/notifications';
import {rateLimit} from '@/lib/rate-limit';
import {jsonSafe} from '@/lib/serializers';
import {getRealWithdrawableBalance} from '@/lib/real-withdrawals';
import {MAX_REAL_WITHDRAWAL_USD,MIN_REAL_WITHDRAWAL_USD,REQUIRED_REAL_WITHDRAWAL_RESERVE_USD} from '@/lib/withdrawal-fee';
import {assertActiveBankAdmin} from '@/lib/platform-bank';
import {lockRealWalletCurrencies} from '@/lib/real-wallet-reservations';
import {cancelWithdrawalApprovalSms,enqueueWithdrawalApprovalSms} from '@/lib/withdrawal-approval-sms-outbox';

const schema=z.object({
	id:z.string().min(1).max(64),
	action:z.enum(['APPROVE','REJECT','REQUEST_INFO','PROCESS','COMPLETE','FAIL']),
	note:z.string().trim().max(500).optional(),
	confirmInternalPosting:z.literal(true).optional(),
	externalPaymentReference:z.string().trim().min(4).max(180).optional(),
	confirmExternalPayout:z.literal(true).optional(),
}).superRefine((value,context)=>{
	if(['REJECT','REQUEST_INFO','FAIL'].includes(value.action)&&(!value.note||value.note.trim().length<3))context.addIssue({code:'custom',path:['note'],message:'A review reason of at least 3 characters is required.'});
	if(value.action==='COMPLETE'&&value.confirmInternalPosting!==true){
		context.addIssue({code:'custom',path:['confirmInternalPosting'],message:'Confirm that this internal BtradeCapital ledger withdrawal should be posted.'});
	}
	if(value.action==='COMPLETE'&&(!value.externalPaymentReference||value.confirmExternalPayout!==true)){
		context.addIssue({code:'custom',path:['externalPaymentReference'],message:'Confirm the manual external payout and enter its reference before completion.'});
	}
});

const pendingStatuses:FundingStatus[]=[FundingStatus.PENDING,FundingStatus.PENDING_REVIEW];

export async function POST(request:Request){
	try{
		const admin=await requireAdmin();
		rateLimit(`admin-withdrawal:${admin.id}`,30,60_000);
		const input=schema.parse(await request.json());
		const idempotencyKey=request.headers.get('Idempotency-Key')||'';
		if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))return NextResponse.json({error:'A valid idempotency key is required.'},{status:400});
		const result=await db.$transaction(async tx=>{
			await assertActiveBankAdmin(tx,admin.id);
			const replay=await tx.auditLog.findFirst({where:{entity:'FUNDING',entityId:input.id,metadata:{path:['idempotencyKey'],equals:idempotencyKey}},select:{id:true,action:true}});
			if(replay){
				const initiatedAction=`WITHDRAWAL_${input.action}_INITIATED`;
				if(replay.action!==`WITHDRAWAL_${input.action}`&&replay.action!==initiatedAction)throw new Error('IDEMPOTENCY_KEY_REUSED');
				return {request:await tx.fundingRequest.findUniqueOrThrow({where:{id:input.id}}),replayed:true};
			}
			const current=await tx.fundingRequest.findUnique({where:{id:input.id}});
			if(!current||current.type!==FundingType.WITHDRAWAL)throw new Error('WITHDRAWAL_NOT_FOUND');
			if(current.accountMode!==AccountMode.REAL)throw new Error('DEMO_WITHDRAWAL_DISABLED');
			if(admin.id===current.userId)throw new Error('WITHDRAWAL_SELF_REVIEW_FORBIDDEN');
			const user=await tx.user.findUnique({where:{id:current.userId},select:{withdrawalEnabled:true,accountRestricted:true,status:true,bankAccount:{select:{status:true}}}});
			if(!user||user.status!=='ACTIVE'||!user.withdrawalEnabled||user.accountRestricted)throw new Error('WITHDRAWAL_RESTRICTED');
			if(['APPROVE','PROCESS','COMPLETE'].includes(input.action)&&user.bankAccount&&(user.bankAccount.status===BankAccountStatus.FROZEN||user.bankAccount.status===BankAccountStatus.CLOSED))throw new Error('WITHDRAWAL_RESTRICTED');

			const stamp=new Date();
			let update:Prisma.FundingRequestUncheckedUpdateManyInput;
			let nextStatus:FundingStatus;
			switch(input.action){
				case 'APPROVE':
					if(!pendingStatuses.includes(current.status))throw new Error('WITHDRAWAL_INVALID_TRANSITION');
					await lockRealWalletCurrencies(tx,current.userId,[current.currency]);
					const account=await ensureUserLedger(tx,current.userId,AccountMode.REAL,current.currency);
					const ledgerBalance=await balance(tx,account.id);
					const available=await getRealWithdrawableBalance(tx,current.userId,ledgerBalance,current.id);
					if(available.lt(current.amount.plus(REQUIRED_REAL_WITHDRAWAL_RESERVE_USD)))throw new Error('INSUFFICIENT_WITHDRAWABLE_FUNDS');
					update={status:FundingStatus.APPROVED,approvalInitiatedById:admin.id,reviewedAt:stamp,adminNote:input.note||current.adminNote};
					nextStatus=FundingStatus.APPROVED;
					break;
				case 'REJECT':
					if(!pendingStatuses.includes(current.status)&&current.status!==FundingStatus.APPROVED)throw new Error('WITHDRAWAL_INVALID_TRANSITION');
					update={status:FundingStatus.REJECTED,reviewedAt:stamp,adminNote:input.note};
					nextStatus=FundingStatus.REJECTED;
					break;
				case 'REQUEST_INFO':
					if(!pendingStatuses.includes(current.status))throw new Error('WITHDRAWAL_INVALID_TRANSITION');
					update={status:FundingStatus.PENDING,reviewedAt:stamp,adminNote:input.note,approvalInitiatedById:null};
					nextStatus=FundingStatus.PENDING;
					break;
				case 'PROCESS':
					if(current.status!==FundingStatus.APPROVED)throw new Error('WITHDRAWAL_INVALID_TRANSITION');
					update={status:FundingStatus.PROCESSING,adminNote:input.note||current.adminNote};
					nextStatus=FundingStatus.PROCESSING;
					break;
				case 'FAIL':
					if(current.status!==FundingStatus.APPROVED&&current.status!==FundingStatus.PROCESSING)throw new Error('WITHDRAWAL_INVALID_TRANSITION');
					const debitReference=`FUNDING:${current.id}:APPROVED_WITHDRAWAL_DEBIT`;
					const debit=tx.ledgerTransaction?await tx.ledgerTransaction.findUnique({where:{reference:debitReference},select:{id:true}}):null;
					if(debit){
						await lockRealWalletCurrencies(tx,current.userId,[current.currency]);
						const account=await ensureUserLedger(tx,current.userId,AccountMode.REAL,current.currency);
						const fee=current.feeAmount??new Prisma.Decimal(0);
						const netPayout=current.creditedAmount??current.amount.minus(fee);
						const payoutAccount=await ensureSystemAccount(tx,`SYSTEM:MANUAL_WITHDRAWAL:REAL:${current.currency}`,`Administrator-approved withdrawal clearing`,current.currency,AccountMode.REAL);
						const feeAccount=fee.gt(0)?await ensureSystemAccount(tx,`SYSTEM:MANUAL_WITHDRAWAL_FEE:REAL:${current.currency}`,`Real withdrawal commission revenue`,current.currency,AccountMode.REAL):payoutAccount;
						await postWithdrawalRefund(tx,{reference:`FUNDING:${current.id}:WITHDRAWAL_REFUND`,description:'Controlled refund of failed or cancelled Real withdrawal',userAccountId:account.id,payoutAccountId:payoutAccount.id,feeAccountId:feeAccount.id,grossAmount:current.amount,netPayout,feeAmount:fee});
					}
					update={status:FundingStatus.FAILED,adminNote:input.note,settlementReference:debit?`FUNDING:${current.id}:WITHDRAWAL_REFUND`:current.settlementReference};
					nextStatus=FundingStatus.FAILED;
					break;
				case 'COMPLETE': {
					if(current.status!==FundingStatus.PROCESSING)throw new Error('WITHDRAWAL_INVALID_TRANSITION');
					const existingPayoutReference=await tx.fundingRequest.findFirst({where:{id:{not:current.id},type:FundingType.WITHDRAWAL,status:FundingStatus.COMPLETED,processingReference:{equals:input.externalPaymentReference,mode:'insensitive'}},select:{id:true}});
					if(existingPayoutReference)throw new Error('DUPLICATE_EXTERNAL_PAYMENT_REFERENCE');
					if(current.amount.lt(MIN_REAL_WITHDRAWAL_USD))throw new Error('WITHDRAWAL_BELOW_MINIMUM');
					if(current.amount.gt(MAX_REAL_WITHDRAWAL_USD))throw new Error('WITHDRAWAL_ABOVE_MAXIMUM');
					await lockRealWalletCurrencies(tx,current.userId,[current.currency]);
					const account=await ensureUserLedger(tx,current.userId,AccountMode.REAL,current.currency);
					const ledgerBalance=await balance(tx,account.id);
					const available=await getRealWithdrawableBalance(tx,current.userId,ledgerBalance,current.id);
					if(available.lt(current.amount.plus(REQUIRED_REAL_WITHDRAWAL_RESERVE_USD)))throw new Error('INSUFFICIENT_WITHDRAWABLE_FUNDS');
					const fee=current.feeAmount??new Prisma.Decimal(0);
					const netPayout=current.creditedAmount??current.amount.minus(fee);
					if(fee.lt(0)||netPayout.lt(0)||!netPayout.plus(fee).equals(current.amount))throw new Error('INVALID_WITHDRAWAL_ALLOCATION');
					const payoutAccount=await ensureSystemAccount(tx,`SYSTEM:MANUAL_WITHDRAWAL:REAL:${current.currency}`,`Administrator-confirmed withdrawal clearing`,current.currency,AccountMode.REAL);
					const feeAccount=fee.gt(0)?await ensureSystemAccount(tx,`SYSTEM:MANUAL_WITHDRAWAL_FEE:REAL:${current.currency}`,`Real withdrawal commission revenue`,current.currency,AccountMode.REAL):payoutAccount;
					await postWithdrawalDebitWithFee(tx,{reference:`FUNDING:${current.id}:INTERNAL_WITHDRAWAL`,description:`Administrator-confirmed Real wallet withdrawal following external payout ${input.externalPaymentReference}`,userAccountId:account.id,payoutAccountId:payoutAccount.id,feeAccountId:feeAccount.id,grossAmount:current.amount,netPayout,feeAmount:fee});
					update={status:FundingStatus.COMPLETED,processingReference:input.externalPaymentReference,processingConfirmedAt:stamp,completionInitiatedById:admin.id,completionProcessingReference:`INTERNAL_LEDGER:${idempotencyKey}`,settlementReference:`FUNDING:${current.id}:INTERNAL_WITHDRAWAL`,settledAt:stamp,adminNote:input.note||current.adminNote};
					nextStatus=FundingStatus.COMPLETED;
					break;
				}
			}

			const changed=await tx.fundingRequest.updateMany({where:{id:current.id,status:current.status,approvalInitiatedById:current.approvalInitiatedById,completionInitiatedById:current.completionInitiatedById,completionProcessingReference:current.completionProcessingReference},data:update});
			if(changed.count!==1)throw new Error('WITHDRAWAL_INVALID_TRANSITION');
			const updated=await tx.fundingRequest.findUniqueOrThrow({where:{id:current.id}});
			await tx.auditLog.create({data:{actorId:admin.id,action:`WITHDRAWAL_${input.action}`,entity:'FUNDING',entityId:current.id,metadata:{
				idempotencyKey,accountMode:current.accountMode,oldStatus:current.status,newStatus:nextStatus,
				note:input.note||null,reviewReason:input.action==='REJECT'||input.action==='FAIL'?input.note||null:null,internalPostingConfirmed:input.action==='COMPLETE',
				internalLedgerOnly:true,externalPayoutConfirmed:input.action==='COMPLETE',
				approvalInitiatedById:input.action==='APPROVE'?admin.id:current.approvalInitiatedById,
				approvedById:input.action==='APPROVE'?admin.id:null,
				completionInitiatedById:input.action==='COMPLETE'?admin.id:current.completionInitiatedById,
				completionConfirmedById:input.action==='COMPLETE'?admin.id:null,
				ledgerDebitReference:input.action==='COMPLETE'?`FUNDING:${current.id}:INTERNAL_WITHDRAWAL`:null,
				externalPaymentReference:input.action==='COMPLETE'?input.externalPaymentReference:null,
				grossAmount:input.action==='COMPLETE'?current.amount.toString():null,
				feeAmount:input.action==='COMPLETE'?(current.feeAmount?.toString()??'0'):null,
				feePercent:input.action==='COMPLETE'?(current.feePercent?.toString()??null):null,
				netLedgerDebit:input.action==='COMPLETE'?(current.creditedAmount?.toString()??current.amount.toString()):null,
			}}});
			if(input.action==='APPROVE'){
				await enqueueWithdrawalApprovalSms(tx,{
					userId:updated.userId,
					fundingRequestId:updated.id,
					reference:updated.id,
					amount:updated.amount,
					feeAmount:updated.feeAmount,
					netAmount:updated.creditedAmount,
					currency:updated.currency,
					netCurrency:updated.creditedCurrency,
				});
			}else if(input.action==='REJECT'||input.action==='FAIL'){
				await cancelWithdrawalApprovalSms(tx,updated.id);
			}
			const notificationMessage:Record<typeof input.action,string>={
				APPROVE:`Your withdrawal was approved for internal ledger settlement. The gross amount and disclosed commission will be debited only after an administrator posts the internal ledger entry. No external payout occurs.`,
				REJECT:`Your withdrawal request was rejected. The reservation has been released and no ledger debit was posted.${input.note?` Reason: ${input.note}`:''}`,
				REQUEST_INFO:'An administrator needs more information about your internal wallet withdrawal request. No ledger debit was posted. Review the request record for details.',
				PROCESS:'Your internal wallet withdrawal request is being processed by an administrator. This status does not mean funds left BtradeCapital.',
				COMPLETE:`An administrator confirmed an external payout with reference ${input.externalPaymentReference} and posted the corresponding internal wallet withdrawal of ${(current.creditedAmount??current.amount).toFixed(2)} ${current.currency}.`,
				FAIL:`Your internal withdrawal request failed or was cancelled. Its reservation was released; no external payment was made.${input.note?` Reason: ${input.note}`:''}`,
			};
			await createNotification(tx,{userId:current.userId,type:NotificationType.WITHDRAWAL,title:`Withdrawal ${nextStatus.toLowerCase().replaceAll('_',' ')}`,message:notificationMessage[input.action],dedupeKey:`withdrawal:${current.id}:${idempotencyKey}`,relatedEntity:'FUNDING',relatedId:current.id,actionUrl:`/wallet/transactions/${current.id}`});
			return {request:updated,replayed:false};
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:20_000});
		const {receiptKey,...safeRequest}=result.request;
		return NextResponse.json({...jsonSafe(safeRequest),hasReceipt:!!receiptKey,replayed:result.replayed},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Enter a valid withdrawal action. Completion requires confirmation of the external payout, its reference, and the internal ledger posting.'},{status:400});
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		const known=['ADMIN_ACCOUNT_REQUIRED','WITHDRAWAL_NOT_FOUND','DEMO_WITHDRAWAL_DISABLED','WITHDRAWAL_SELF_REVIEW_FORBIDDEN','WITHDRAWAL_RESTRICTED','WITHDRAWAL_INVALID_TRANSITION','IDEMPOTENCY_KEY_REUSED','INSUFFICIENT_WITHDRAWABLE_FUNDS','WITHDRAWAL_BELOW_MINIMUM','WITHDRAWAL_ABOVE_MAXIMUM','DUPLICATE_EXTERNAL_PAYMENT_REFERENCE'];
		if(error instanceof Error&&known.includes(error.message)){
			const status=error.message==='ADMIN_ACCOUNT_REQUIRED'||error.message==='WITHDRAWAL_SELF_REVIEW_FORBIDDEN'?403:error.message==='WITHDRAWAL_NOT_FOUND'?404:409;
			const message=error.message==='ADMIN_ACCOUNT_REQUIRED'?'An active administrator account is required.':error.message==='INSUFFICIENT_WITHDRAWABLE_FUNDS'?`Approval cannot proceed while keeping at least $${REQUIRED_REAL_WITHDRAWAL_RESERVE_USD.toLocaleString('en-US')} available after reservations.`:error.message==='WITHDRAWAL_BELOW_MINIMUM'?`Completion is not available because the request is below the $${MIN_REAL_WITHDRAWAL_USD.toLocaleString('en-US')} minimum.`:error.message==='WITHDRAWAL_ABOVE_MAXIMUM'?`Completion is not available because the request exceeds the $${MAX_REAL_WITHDRAWAL_USD.toLocaleString('en-US')} maximum.`:error.message==='DUPLICATE_EXTERNAL_PAYMENT_REFERENCE'?'That external payout reference is already recorded on another completed withdrawal.':'The withdrawal request could not be updated.';
			return NextResponse.json({error:message},{status});
		}
		if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2034')return NextResponse.json({error:'The request changed during processing. Retry with the same idempotency key.'},{status:409});
		console.error('Withdrawal lifecycle update failed.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to update the withdrawal request.'},{status:503});
	}
}
