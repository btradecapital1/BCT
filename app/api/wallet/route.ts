import {NextResponse} from 'next/server';
import {AccountMode,BankAccountStatus,Prisma,FundingStatus,FundingType,NotificationType} from '@prisma/client';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {balance,ensureUserLedger,roundUsdAmount} from '@/lib/ledger';
import {jsonSafe} from '@/lib/serializers';
import {createNotification} from '@/lib/notifications';
import {notifyActiveAdmins} from '@/lib/notifications';
import {emailDeliveryStatus,sendSupportEmail} from '@/lib/email';
import {validateWithdrawal} from '@/lib/production-policy';
import {getRealWithdrawableBalance} from '@/lib/real-withdrawals';
import {calculateWithdrawalAmounts,getWithdrawalEligibilityIssue,MAX_REAL_WITHDRAWAL_USD,MIN_REAL_WITHDRAWAL_USD,REQUIRED_REAL_WITHDRAWAL_RESERVE_USD,WITHDRAWAL_COMMISSION_PERCENT} from '@/lib/withdrawal-fee';
import {availableWalletAmount,getRealWalletReservations,lockRealWalletCurrencies} from '@/lib/real-wallet-reservations';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {writeSecurityEvent} from '@/lib/structured-security';
import {assertBankAccountActive} from '@/lib/platform-bank';
import {decryptWithdrawalBeneficiary} from '@/lib/withdrawal-beneficiary';

const schema=z.object({
	type:z.nativeEnum(FundingType),
	amount:z.number().positive().max(100000000),
	currency:z.string().trim().max(8).optional(),
	reference:z.string().trim().max(180).optional(),
	withdrawalDestinationId:z.string().trim().min(1).max(64).optional(),
	note:z.string().trim().max(500).optional(),
}).strict().superRefine((value,context)=>{
	if(value.type===FundingType.DEPOSIT&&value.withdrawalDestinationId)context.addIssue({code:z.ZodIssueCode.custom,path:['withdrawalDestinationId'],message:'A withdrawal beneficiary cannot be used for a deposit.'});
	if(value.type===FundingType.WITHDRAWAL&&value.reference)context.addIssue({code:z.ZodIssueCode.custom,path:['reference'],message:'Use a saved beneficiary for withdrawals.'});
});

const reservingStatuses=[FundingStatus.PENDING,FundingStatus.PENDING_REVIEW,FundingStatus.APPROVED,FundingStatus.PROCESSING];

export async function GET(request:Request){
	try{
		const user=await requireUser();
		const currentUser=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,aureviaExchangeId:true}});
		if(!currentUser||currentUser.status!=='ACTIVE')return NextResponse.json({error:'Wallet account is unavailable.'},{status:403});
		const requestedMode=new URL(request.url).searchParams.get('accountMode');
		if(requestedMode&&requestedMode!==currentUser.accountMode)return NextResponse.json({error:'Wallet account mode does not match your active account.'},{status:409,headers:{'Cache-Control':'private, no-store'}});
		const account=await ensureUserLedger(db,user.id,currentUser.accountMode,'USD');
		if(new URL(request.url).searchParams.get('balanceOnly')==='1'){
			const walletBalance=await balance(db,account.id,account.currency);
			const withdrawableBalance=currentUser.accountMode===AccountMode.REAL
				?await getRealWithdrawableBalance(db,user.id,walletBalance)
				:null;
			return NextResponse.json(jsonSafe({
				accountMode:currentUser.accountMode,
				balance:walletBalance,
				withdrawableBalance,
				balances:[{currency:account.currency,balance:walletBalance}],
			}),{headers:{'Cache-Control':'private, no-store'}});
		}
		if(currentUser.accountMode===AccountMode.DEMO){
			const virtualBalance=await balance(db,account.id,account.currency);
			const directDeposits=await db.ledgerTransaction.findMany({
				where:{reference:{startsWith:'ADMIN_DIRECT_DEPOSIT:'},entries:{some:{accountId:account.id}}},
				orderBy:{createdAt:'desc'},
				take:100,
				include:{entries:{where:{accountId:account.id},select:{type:true,amount:true,account:{select:{currency:true}}}}},
			});
			const adminLedgerReceipts=directDeposits.flatMap(transaction=>{
				const entry=transaction.entries[0];
				return entry?[{id:transaction.id,reference:transaction.reference,description:transaction.description,type:entry.type,amount:entry.amount,currency:entry.account.currency,createdAt:transaction.createdAt}]:[];
			});
			return NextResponse.json(jsonSafe({accountMode:AccountMode.DEMO,aureviaExchangeId:currentUser.aureviaExchangeId,balance:virtualBalance,withdrawableBalance:null,balances:[{currency:'USD',balance:virtualBalance}],transactions:[],adminLedgerReceipts,tradingTransactions:[]}),{headers:{'Cache-Control':'private, no-store'}});
		}
		const [accountsResult,transactionsResult]=await Promise.allSettled([
			db.ledgerAccount.findMany({where:{userId:user.id,accountMode:currentUser.accountMode,code:{startsWith:`USER:${user.id}:${currentUser.accountMode}:`}},orderBy:{currency:'asc'},select:{id:true,currency:true}}),
			db.fundingRequest.findMany({where:{userId:user.id,accountMode:currentUser.accountMode},orderBy:{createdAt:'desc'},take:100,select:{
				id:true,type:true,method:true,amount:true,creditedAmount:true,feeAmount:true,feePercent:true,creditedCurrency:true,currency:true,status:true,accountMode:true,createdAt:true,reviewedAt:true,verifiedAt:true,settledAt:true,settlementReference:true,processingReference:true,processingConfirmedAt:true,withdrawalDestinationId:true,transactionReference:true,referenceInfo:true,senderInfo:true,destinationInfo:true,beneficiaryInfo:true,network:true,note:true,adminNote:true,receiptKey:true,
				user:{select:{name:true,email:true}},
				withdrawalDestination:{select:{nickname:true,countryCode:true,network:true,asset:true,maskedLabel:true}},
				withdrawalDestinationSnapshot:{select:{nickname:true,countryCode:true,network:true,asset:true,maskedLabel:true}},
			}}),
		]);
		if(accountsResult.status==='rejected'){
			throw accountsResult.reason;
		}
		const accounts=accountsResult.value;
		const transactions=transactionsResult.status==='fulfilled'?transactionsResult.value:[];
		if(transactionsResult.status==='rejected'){
			console.error('[wallet] Funding history query failed; returning authoritative balances without funding history.');
		}
		const balances=await Promise.all(accounts.map(async account=>{
			const [walletBalanceResult,reservationsResult]=await Promise.allSettled([
				balance(db,account.id,account.currency),
				getRealWalletReservations(db,user.id,account.currency),
			]);
			if(walletBalanceResult.status==='rejected')throw walletBalanceResult.reason;
			const walletBalance=walletBalanceResult.value;
			if(reservationsResult.status==='rejected'){
				console.error('[wallet] Reservation query failed; returning the ledger balance without reservation-adjusted availability.');
				return {
					currency:account.currency,
					balance:walletBalance,
					availableBalance:null,
					reservedBalance:null,
					reservedBuyFunds:new Prisma.Decimal(0),
					reservedSellAssets:new Prisma.Decimal(0),
					reservedWithdrawals:new Prisma.Decimal(0),
				};
			}
			const reservations=reservationsResult.value;
			const availableBalance=availableWalletAmount(walletBalance,reservations);
			return {
				currency:account.currency,
				balance:walletBalance,
				availableBalance,
				reservedBalance:walletBalance.minus(availableBalance),
				reservedBuyFunds:reservations.buy,
				reservedSellAssets:reservations.sell,
				reservedWithdrawals:reservations.withdrawals,
			};
		}));
		const usdBalance=balances.find(item=>item.currency.toUpperCase()==='USD')?.balance??null;
		const accountIds=accounts.map(account=>account.id);
		const usdAccountIds=accounts.filter(account=>account.currency.toUpperCase()==='USD').map(account=>account.id);
		const optionalResults=await Promise.allSettled([
			currentUser.accountMode===AccountMode.REAL
				?getRealWithdrawableBalance(db,user.id,usdBalance??new Prisma.Decimal(0))
				:Promise.resolve(null),
			accountIds.length?db.ledgerTransaction.findMany({
			where:{OR:[
				{reference:{startsWith:`ADMIN:${currentUser.accountMode}:${user.id}:`}},
				{reference:{startsWith:'ADMIN_DIRECT_DEPOSIT:'}},
			],entries:{some:{accountId:{in:accountIds}}}},
			orderBy:{createdAt:'desc'},
			take:100,
			include:{entries:{where:{accountId:{in:accountIds}},select:{type:true,amount:true,account:{select:{currency:true}}}}},
			}):Promise.resolve([]),
			usdAccountIds.length?db.ledgerTransaction.findMany({
			where:{accountMode:AccountMode.REAL,reference:{startsWith:'REAL:SIMULATED_TRADE:'},entries:{some:{accountId:{in:usdAccountIds}}}},
			orderBy:{createdAt:'desc'},
			take:100,
			include:{entries:{where:{accountId:{in:usdAccountIds}},select:{type:true,amount:true,account:{select:{currency:true}}}}},
			}):Promise.resolve([]),
			transactions.length?db.auditLog.findMany({where:{entity:'FUNDING',entityId:{in:transactions.map(transaction=>transaction.id)},action:{in:['FUNDING_APPROVED','BTC_DEPOSIT_APPROVED','WITHDRAWAL_APPROVE','FUNDING_REJECTED','WITHDRAWAL_REJECT','WITHDRAWAL_FAIL']}},select:{entityId:true,action:true,createdAt:true,metadata:true,actor:{select:{name:true,email:true}}},orderBy:{createdAt:'desc'}}):Promise.resolve([]),
		]);
		const withdrawableBalance=optionalResults[0].status==='fulfilled'?optionalResults[0].value:null;
		const adminLedgerTransactions=optionalResults[1].status==='fulfilled'?optionalResults[1].value:[];
		const tradingTransactions=optionalResults[2].status==='fulfilled'?optionalResults[2].value:[];
		const approvals=optionalResults[3].status==='fulfilled'?optionalResults[3].value:[];
		if(optionalResults.slice(0).some(result=>result.status==='rejected')){
			console.error('[wallet] One or more auxiliary wallet history queries failed; returning the core wallet payload.');
		}
		const balanceDetails=balances.map(item=>({
			...item,
			withdrawableBalance:item.currency.toUpperCase()==='USD'?withdrawableBalance:null,
			withdrawalSupported:item.currency.toUpperCase()==='USD',
		}));
		const adminLedgerReceipts=adminLedgerTransactions.flatMap(transaction=>{
			const entry=transaction.entries[0];
			return entry?[{id:transaction.id,reference:transaction.reference,description:transaction.description,type:entry.type,amount:entry.amount,currency:entry.account.currency,createdAt:transaction.createdAt}]:[];
		});
		const safeTradingTransactions=tradingTransactions.flatMap(transaction=>{
			const entry=transaction.entries[0];
			return entry?[{id:transaction.id,description:transaction.description.replace(/^simulated\s+/i,'S2 trade '),type:entry.type,amount:entry.amount,currency:entry.account.currency,createdAt:transaction.createdAt}]:[];
		});
		const approvalByRequest=new Map();
		const reviewReasonByRequest=new Map<string,string>();
		for(const approval of approvals){
			if(!approval.entityId)continue;
			const metadata=approval.metadata&&typeof approval.metadata==='object'&&!Array.isArray(approval.metadata)?approval.metadata as Record<string,unknown>:{};
			if(['FUNDING_REJECTED','WITHDRAWAL_REJECT','WITHDRAWAL_FAIL'].includes(approval.action)&&typeof metadata.reviewReason==='string'){
				if(!reviewReasonByRequest.has(approval.entityId))reviewReasonByRequest.set(approval.entityId,metadata.reviewReason);
				continue;
			}
			if(!approvalByRequest.has(approval.entityId)&&['FUNDING_APPROVED','BTC_DEPOSIT_APPROVED','WITHDRAWAL_APPROVE'].includes(approval.action)){
				approvalByRequest.set(approval.entityId,{reviewedAt:approval.createdAt,reviewedBy:approval.actor,previousBalance:typeof metadata.previousBalance==='string'?metadata.previousBalance:null,resultingBalance:typeof metadata.resultingBalance==='string'?metadata.resultingBalance:null});
			}
		}
		const safeTransactions=transactions.map(({receiptKey,withdrawalDestinationSnapshot,adminNote,...transaction})=>{
			const approval=approvalByRequest.get(transaction.id);
			const approvedFromAudit=Boolean(approval)&&(transaction.status===FundingStatus.PENDING||transaction.status===FundingStatus.PENDING_REVIEW);
			void adminNote;
			const reviewedStatus=approvedFromAudit?FundingStatus.APPROVED:transaction.status;
			return {...transaction,...(approvedFromAudit?{status:FundingStatus.APPROVED,reviewedAt:transaction.reviewedAt||approval.reviewedAt}:{}),withdrawalDestination:withdrawalDestinationSnapshot||transaction.withdrawalDestination,hasReceipt:!!receiptKey,...(approval||{}),...(reviewedStatus===FundingStatus.REJECTED||reviewedStatus===FundingStatus.FAILED?{reviewReason:reviewReasonByRequest.get(transaction.id)}:{})};
		});
		return NextResponse.json(jsonSafe({accountMode:currentUser.accountMode,aureviaExchangeId:currentUser.aureviaExchangeId,balance:usdBalance,withdrawableBalance,balances:balanceDetails,transactions:safeTransactions,adminLedgerReceipts,tradingTransactions:safeTradingTransactions}),{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
		console.error(`Wallet data unavailable (${/^[A-Z0-9_]{2,32}$/.test(code)?code:error instanceof Error?error.name:'UnknownError'}).`);
		return NextResponse.json({error:'Wallet data is temporarily unavailable.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}

export async function POST(req:Request){
	try{
		if(!isAllowedMutationOrigin(req)){
			await writeSecurityEvent({type:'ORIGIN_REJECTED',action:'WALLET_MUTATION_ORIGIN_REJECTED',entity:'WALLET',alert:true,metadata:{origin:req.headers.get('origin')}});
			return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		}
		const user=await requireUser();
		const currentUser=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,depositEnabled:true,withdrawalEnabled:true,accountRestricted:true}});
		if(!currentUser||currentUser.status!=='ACTIVE')return NextResponse.json({error:'Wallet account is unavailable.'},{status:403});
		if(currentUser.accountMode===AccountMode.DEMO)return NextResponse.json({error:'Deposits and withdrawals are available in Real Mode only.'},{status:403});
		if(req.headers.get('content-type')?.includes('multipart/form-data'))return NextResponse.json({error:'Internal wallet requests accept structured request details only.'},{status:415});
		const parsed=schema.parse(await req.json());
		if(parsed.type===FundingType.DEPOSIT)return NextResponse.json({error:'Submit deposits through the evidence-first deposit form.'},{status:409});
		if(parsed.currency!=='USD')return NextResponse.json({error:'Deposits and withdrawals must be denominated in USD.'},{status:400});
		const idempotencyKey=req.headers.get('Idempotency-Key');
		if(!idempotencyKey||idempotencyKey.length>128)return NextResponse.json({error:'A valid idempotency key is required.'},{status:400});
		await distributedRateLimit(`real-withdrawal:${user.id}`,5,60_000);
		if(!currentUser.withdrawalEnabled)throw new Error('WITHDRAWAL_DISABLED');
		if(currentUser.accountRestricted)throw new Error('ACCOUNT_RESTRICTED');
		const currency='USD';
		const amount=roundUsdAmount(parsed.amount);
		if(amount.lte(0))throw new Error('INVALID_AMOUNT');
		const limitIssue=getWithdrawalEligibilityIssue(amount.toString());
		if(limitIssue==='BELOW_MINIMUM')throw new Error('WITHDRAWAL_BELOW_MINIMUM');
		if(limitIssue==='ABOVE_MAXIMUM')throw new Error('WITHDRAWAL_ABOVE_MAXIMUM');
		const withdrawalAmounts=calculateWithdrawalAmounts(amount.toString());
		if(!withdrawalAmounts.feeCents||withdrawalAmounts.netCents<=0)throw new Error('WITHDRAWAL_AMOUNT_BELOW_COMMISSION_MINIMUM');
		const withdrawalFee=new Prisma.Decimal(withdrawalAmounts.feeCents).div(100);
		const withdrawalNet=new Prisma.Decimal(withdrawalAmounts.netCents).div(100);
		const result=await db.$transaction(async tx=>{
			const activeUser=await tx.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
			if(!activeUser||activeUser.status!=='ACTIVE')throw new Error('WALLET_ACCOUNT_UNAVAILABLE');
			if(activeUser.accountMode!==currentUser.accountMode)throw new Error('ACCOUNT_MODE_CHANGED');
			const duplicate=await tx.fundingRequest.findUnique({where:{idempotencyKey}});
			if(duplicate){
				if(duplicate.userId!==user.id||duplicate.accountMode!==currentUser.accountMode||duplicate.type!==FundingType.WITHDRAWAL||!duplicate.amount.equals(amount)||duplicate.currency!==currency||duplicate.paymentMethodId!==null||duplicate.transactionReference!==null||(duplicate.referenceInfo??null)!==null||(duplicate.senderInfo??null)!==null||(duplicate.destinationInfo??null)!==null||(duplicate.network??null)!==null||(duplicate.note??null)!==(parsed.note||null)||(duplicate.withdrawalDestinationId??null)!==(parsed.withdrawalDestinationId??null))throw new Error('IDEMPOTENCY_KEY_REUSED');
				return {request:duplicate,replay:true};
			}
			const freshAuthentication=await tx.securitySession.updateMany({
				where:{userId:user.id,sessionHash:user.sessionHash,revokedAt:null,expiresAt:{gt:new Date()},reauthenticatedAt:{gt:new Date(Date.now()-5*60_000)}},
				data:{reauthenticatedAt:null},
			});
			if(freshAuthentication.count!==1)throw new Error('FRESH_AUTH_REQUIRED');
			const withdrawalDestination=parsed.withdrawalDestinationId
				?await tx.withdrawalDestination.findFirst({where:{id:parsed.withdrawalDestinationId,userId:user.id,accountMode:AccountMode.REAL,type:'BANK_TRANSFER'},select:{id:true,type:true,nickname:true,countryCode:true,network:true,asset:true,maskedLabel:true,ciphertext:true,iv:true,authTag:true}})
				:null;
			if(!withdrawalDestination)throw new Error(parsed.withdrawalDestinationId?'WITHDRAWAL_BENEFICIARY_NOT_FOUND':'WITHDRAWAL_BENEFICIARY_REQUIRED');
			if(decryptWithdrawalBeneficiary(withdrawalDestination).currency!==currency)throw new Error('WITHDRAWAL_CURRENCY_MISMATCH');
			const fundingUser=await tx.user.findUniqueOrThrow({where:{id:user.id},select:{kycStatus:true,depositEnabled:true,withdrawalEnabled:true,accountRestricted:true,bankAccount:{select:{status:true}}}});
			if(currentUser.accountMode===AccountMode.REAL)await assertBankAccountActive(tx,user.id);
			if(!fundingUser.withdrawalEnabled)throw new Error('WITHDRAWAL_DISABLED');
			if(fundingUser.accountRestricted)throw new Error('ACCOUNT_RESTRICTED');
			if(fundingUser.bankAccount&&(fundingUser.bankAccount.status===BankAccountStatus.FROZEN||fundingUser.bankAccount.status===BankAccountStatus.CLOSED))throw new Error('BANK_ACCOUNT_FROZEN');
			await lockRealWalletCurrencies(tx,user.id,[currency]);
			const account=await ensureUserLedger(tx,user.id,currentUser.accountMode,currency);
			const currentBalance=await balance(tx,account.id);
			const pending=await tx.fundingRequest.aggregate({where:{userId:user.id,accountMode:currentUser.accountMode,currency,type:FundingType.WITHDRAWAL,status:{in:reservingStatuses}},_sum:{amount:true}});
			const reserved=pending._sum.amount??new Prisma.Decimal(0);
			validateWithdrawal({balance:currentBalance.toString(),pending:reserved.toString(),amount:amount.toString(),withdrawalEnabled:fundingUser.withdrawalEnabled,accountRestricted:fundingUser.accountRestricted,kycStatus:fundingUser.kycStatus});
			const withdrawable=await getRealWithdrawableBalance(tx,user.id,currentBalance);
			if(getWithdrawalEligibilityIssue(amount.toString(),withdrawable.toString())==='INSUFFICIENT_RESERVE')throw new Error('WITHDRAWAL_RESERVE_REQUIRED');
			const request=await tx.fundingRequest.create({data:{
				userId:user.id,
				type:FundingType.WITHDRAWAL,
				method:'Internal Real withdrawal request',
				amount,
				...(withdrawalFee&&withdrawalNet?{feeAmount:withdrawalFee,feePercent:new Prisma.Decimal(WITHDRAWAL_COMMISSION_PERCENT),creditedAmount:withdrawalNet,creditedCurrency:currency}:{}),
				currency,
				status:FundingStatus.PENDING_REVIEW,
				accountMode:currentUser.accountMode,
				paymentMethodId:null,
				idempotencyKey,
				transactionReference:null,
				referenceInfo:null,
				senderInfo:null,
				destinationInfo:null,
				beneficiaryInfo:null,
				network:null,
				withdrawalDestinationId:withdrawalDestination?.id??null,
				...(withdrawalDestination?{withdrawalDestinationSnapshot:{create:{
					type:withdrawalDestination.type,nickname:withdrawalDestination.nickname,countryCode:withdrawalDestination.countryCode,
					network:withdrawalDestination.network,asset:withdrawalDestination.asset,maskedLabel:withdrawalDestination.maskedLabel,
					ciphertext:withdrawalDestination.ciphertext,iv:withdrawalDestination.iv,authTag:withdrawalDestination.authTag,
				}}}:{}),
				note:parsed.note||null,
				receiptKey:null,
			}});
			await tx.auditLog.create({data:{actorId:user.id,action:'FUNDING_SUBMITTED',entity:'FUNDING',entityId:request.id,metadata:{type:request.type,accountMode:request.accountMode,currency:request.currency,amount:request.amount.toString(),feeAmount:request.feeAmount?.toString()??null,feePercent:request.feePercent?.toString()??null,netLedgerAmount:request.creditedAmount?.toString()??null,internalLedgerOnly:true}}});
			await createNotification(tx,{userId:user.id,type:NotificationType.WITHDRAWAL,title:'Real withdrawal request submitted',message:`Your internal wallet withdrawal request is reserved for administrator review. The disclosed ${WITHDRAWAL_COMMISSION_PERCENT}% ledger fee (${request.feeAmount?.toFixed(2)} USD) is recorded only when the internal ledger withdrawal is completed. No external payout occurs.`,dedupeKey:`funding:${request.id}:submitted`,relatedEntity:'FUNDING',relatedId:request.id,actionUrl:`/wallet/transactions/${request.id}`});
			await notifyActiveAdmins(tx,{type:NotificationType.WITHDRAWAL,title:'New Real withdrawal request',message:`A Real account withdrawal request for ${request.amount.toFixed(2)} USD awaits administrator review. Disclosed ledger fee: ${request.feeAmount?.toFixed(2)} USD; net ledger debit: ${request.creditedAmount?.toFixed(2)} USD. This request does not initiate any external payment or transfer.`,dedupeKey:`funding:${request.id}:admin`,relatedEntity:'FUNDING',relatedId:request.id,actionUrl:'/admin'});
			return {request,replay:false};
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});
		const {receiptKey:storedReceiptKey,...safeRequest}=result.request;
		let emailDelivery:'sent'|'not-configured'|'failed'='not-configured';
		if(!result.replay){
			const delivery=await sendSupportEmail(`New internal ${result.request.type.toLowerCase()} request`,[`Request: ${result.request.id}`,`User: ${user.id}`,`Account mode: ${result.request.accountMode}`,`Amount: ${result.request.amount.toString()} ${result.request.currency}`,...(result.request.type===FundingType.WITHDRAWAL?[`Ledger fee (${result.request.feePercent?.toString()||WITHDRAWAL_COMMISSION_PERCENT}%): ${result.request.feeAmount?.toString()||'Not recorded'} ${result.request.currency}`,`Net ledger debit: ${result.request.creditedAmount?.toString()||'Not recorded'} ${result.request.creditedCurrency||result.request.currency}`]:[]),`Status: ${result.request.status}`].join('\n'));
			emailDelivery=emailDeliveryStatus(delivery);
		}
		return NextResponse.json({...jsonSafe(safeRequest),withdrawalDestination:null,hasReceipt:!!storedReceiptKey,emailDelivery},{status:result.replay?200:201});
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus});
		if(error instanceof ZodError)return NextResponse.json({error:'Check the funding amount and provide only the internal wallet request fields.'},{status:400});
		if(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2002')return NextResponse.json({error:'This submission was already received.'},{status:409});
		if(error instanceof Error&&error.message==='ACCOUNT_MODE_CHANGED')return NextResponse.json({error:'Your active account mode changed. Refresh and submit the request again.'},{status:409});
		if(error instanceof Error&&error.message==='WALLET_ACCOUNT_UNAVAILABLE')return NextResponse.json({error:'Wallet account is unavailable.'},{status:403});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many funding requests. Try again later.'},{status:429});
		if(error instanceof Error&&error.message==='FRESH_AUTH_REQUIRED')return NextResponse.json({error:'Verify your current password and authenticator code before requesting a withdrawal.',code:'REAUTH_REQUIRED'},{status:428});
		if(error instanceof Error&&['WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED','WITHDRAWAL_BENEFICIARY_INVALID','WITHDRAWAL_BENEFICIARY_DECRYPTION_FAILED'].includes(error.message))return NextResponse.json({error:'The saved beneficiary could not be securely verified. Contact support before retrying.'},{status:503});
		if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2034')return NextResponse.json({error:'The account changed while submitting this request. Refresh and try again.'},{status:409});
		const known=['IDEMPOTENCY_KEY_REUSED','DEPOSIT_REFERENCE_ALREADY_USED','INSUFFICIENT_AVAILABLE_BALANCE','DEPOSITS_DISABLED','WITHDRAWAL_DISABLED','ACCOUNT_RESTRICTED','BANK_ACCOUNT_FROZEN','REAL_KYC_REQUIRED','INVALID_AMOUNT','FIRST_TRADE_REQUIRED','WITHDRAWAL_BELOW_MINIMUM','WITHDRAWAL_ABOVE_MAXIMUM','WITHDRAWAL_RESERVE_REQUIRED','WITHDRAWAL_AMOUNT_BELOW_COMMISSION_MINIMUM','WITHDRAWAL_BENEFICIARY_REQUIRED','WITHDRAWAL_BENEFICIARY_NOT_FOUND','WITHDRAWAL_CURRENCY_MISMATCH'];
		if(error instanceof Error&&known.includes(error.message)){
			const messages:Record<string,string>={
				WITHDRAWAL_BELOW_MINIMUM:`The minimum Real withdrawal request is $${MIN_REAL_WITHDRAWAL_USD.toLocaleString('en-US')}.`,
				WITHDRAWAL_ABOVE_MAXIMUM:`The maximum Real withdrawal request is $${MAX_REAL_WITHDRAWAL_USD.toLocaleString('en-US')}.`,
				WITHDRAWAL_RESERVE_REQUIRED:`Keep at least $${REQUIRED_REAL_WITHDRAWAL_RESERVE_USD.toLocaleString('en-US')} available after this request and other reservations.`,
				WITHDRAWAL_AMOUNT_BELOW_COMMISSION_MINIMUM:'Withdrawal must be at least $0.05 so the 10% commission rounds to at least $0.01.',
				WITHDRAWAL_CURRENCY_MISMATCH:'The selected beneficiary currency does not match the supported USD wallet. Currency conversion is not available.',
			};
			const status=error.message==='IDEMPOTENCY_KEY_REUSED'||error.message==='DEPOSIT_REFERENCE_ALREADY_USED'||error.message==='WITHDRAWAL_BENEFICIARY_NOT_FOUND'?409:error.message==='DEPOSITS_DISABLED'||error.message==='ACCOUNT_RESTRICTED'||error.message==='BANK_ACCOUNT_FROZEN'||error.message==='WITHDRAWAL_DISABLED'||error.message==='REAL_KYC_REQUIRED'||error.message==='FIRST_TRADE_REQUIRED'?403:error.message==='WITHDRAWAL_RESERVE_REQUIRED'?409:400;
			return NextResponse.json({error:error.message==='BANK_ACCOUNT_FROZEN'?'Your BtradeCapital Real account is frozen and cannot request internal withdrawals.':error.message==='WITHDRAWAL_BENEFICIARY_REQUIRED'?'Choose a saved bank beneficiary before submitting a withdrawal.':error.message==='DEPOSIT_REFERENCE_ALREADY_USED'?'This deposit reference has already been submitted for review.':messages[error.message]||error.message.replaceAll('_',' ').toLowerCase()},{status});
		}
		const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
		if(['P1001','P1002','P1017','P2021','P2022'].includes(code))return NextResponse.json({error:'Funding service is temporarily unavailable.'},{status:503});
		console.error(`Funding request failed (${/^[A-Z0-9_]{2,32}$/.test(code)?code:error instanceof Error?error.name:'UnknownError'}).`);
		return NextResponse.json({error:'Unable to submit this funding request.'},{status:500});
	}
}
