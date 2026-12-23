import {NextResponse} from 'next/server';
import {AccountMode,CryptoDepositStatus,Prisma} from '@prisma/client';
import {z,ZodError} from 'zod';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {isAllowedMutationOrigin} from '@/lib/request-security';
import {distributedRateLimit} from '@/lib/distributed-rate-limit';
import {writeSecurityEvent} from '@/lib/structured-security';
import {isCryptoAutoCreditEnabled} from '@/lib/crypto-deposit';
import {createPrivateObjectKey,deletePrivateObject,PrivateStorageError,uploadPrivateObject} from '@/lib/private-storage';
import {FundingEvidenceError,maxFundingEvidenceBytes,readBoundedRequestBody,validateFundingEvidence} from '@/lib/funding-evidence';
import {createNotification,notifyActiveAdmins} from '@/lib/notifications';
import {WithdrawalDestinationType} from '@prisma/client';
import {decryptCryptoDepositBeneficiary} from '@/lib/withdrawal-beneficiary';

const schema=z.object({
	addressId:z.string().min(1).max(64),
	beneficiaryId:z.string().min(1).max(64),
	amount:z.number().finite().positive().max(100000000),
	intendedUsdAmount:z.number().finite().positive().max(100000000).optional(),
	transactionHash:z.string().trim().regex(/^[A-Za-z0-9]{8,256}$/).optional(),
	submittedMemo:z.string().trim().max(128).optional(),
	depositorName:z.string().trim().min(2).max(120),
	note:z.string().trim().max(500).optional(),
}).strict();

export async function GET(){
	try{
		const user=await requireUser();
		const deposits=await db.cryptoDeposit.findMany({where:{userId:user.id},orderBy:{createdAt:'desc'},take:100,include:{addressRecord:{select:{displayName:true,status:true}}}});
		return NextResponse.json({deposits:deposits.map(({evidenceKey,...deposit})=>({...deposit,hasEvidence:Boolean(evidenceKey)}))},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		return NextResponse.json({error:'Forbidden'},{status:403});
	}
}

export async function POST(request:Request){
	let evidenceKey:string|undefined;
	let ownerId:string|undefined;
	try{
		if(isCryptoAutoCreditEnabled())return NextResponse.json({error:'Automatic crypto deposit crediting is disabled.'},{status:403});
		if(!isAllowedMutationOrigin(request)){
			await writeSecurityEvent({type:'ORIGIN_REJECTED',action:'CRYPTO_DEPOSIT_ORIGIN_REJECTED',entity:'CRYPTO_DEPOSIT',alert:true,metadata:{origin:request.headers.get('origin')}});
			return NextResponse.json({error:'Cross-origin request rejected.'},{status:403});
		}
		const user=await requireUser();
		const idempotencyKey=request.headers.get('Idempotency-Key')||'';
		if(!/^[A-Za-z0-9_-]{12,128}$/.test(idempotencyKey))return NextResponse.json({error:'A valid idempotency key is required.'},{status:400});
		await distributedRateLimit(`crypto-deposit:${user.id}`,10,60*60_000);
		const contentType=request.headers.get('content-type');
		if(!contentType?.toLowerCase().startsWith('multipart/form-data;'))return NextResponse.json({error:'Submit the deposit evidence as a multipart upload.'},{status:400});
		const body=await readBoundedRequestBody(request,maxFundingEvidenceBytes+256*1024);
		const boundedRequest=new Request(request.url,{method:'POST',headers:{'content-type':contentType},body});
		const form=await boundedRequest.formData();
		const file=form.get('evidence');
		if(!(file instanceof File))return NextResponse.json({error:'Upload payment evidence to submit a deposit request.'},{status:400});
		if(file.size>maxFundingEvidenceBytes)return NextResponse.json({error:'Evidence must be 5 MB or smaller.'},{status:413});
		const bytes=Buffer.from(await file.arrayBuffer());
		const evidence=validateFundingEvidence(file,bytes,{imagesOnly:true});
		const stringValue=(key:string)=>{const value=form.get(key);return typeof value==='string'?value.trim():''};
		const input=schema.parse({
			addressId:stringValue('addressId'),
			beneficiaryId:stringValue('beneficiaryId'),
			amount:Number(stringValue('amount')),
			...(stringValue('intendedUsdAmount')?{intendedUsdAmount:Number(stringValue('intendedUsdAmount'))}:{}),
			...(stringValue('transactionHash')?{transactionHash:stringValue('transactionHash')}:{}),
			...(stringValue('submittedMemo')?{submittedMemo:stringValue('submittedMemo')}:{}),
			...(stringValue('note')?{note:stringValue('note')}:{}),
		});
		const selectedAsset=stringValue('asset');
		const selectedNetwork=stringValue('network');
		const transactionHash=selectedAsset==='BTC'?input.transactionHash?.toLowerCase():input.transactionHash;
		ownerId=user.id;
		const initialAddress=await db.cryptoDepositAddress.findFirst({where:{id:input.addressId,status:'ACTIVE'},select:{asset:true,network:true}});
		if(!initialAddress)return NextResponse.json({error:'That receiving address is unavailable.'},{status:404});
		if(selectedAsset!==initialAddress.asset||selectedNetwork!==initialAddress.network)return NextResponse.json({error:'The selected cryptocurrency and network do not match the receiving address.'},{status:400});
		if(initialAddress.asset==='BTC'&&transactionHash&&!/^[a-f0-9]{64}$/.test(transactionHash))return NextResponse.json({error:'Enter a valid 64-character Bitcoin transaction hash.'},{status:400});
		evidenceKey=createPrivateObjectKey('receipt',user.id,evidence.contentType);
		await uploadPrivateObject('receipt',user.id,evidenceKey,bytes,evidence.contentType);
		const result=await db.$transaction(async tx=>{
			const duplicate=await tx.cryptoDeposit.findUnique({where:{idempotencyKey}});
			if(duplicate){
				if(duplicate.userId!==user.id)throw new Error('IDEMPOTENCY_KEY_REUSED');
				return {deposit:duplicate,replayed:true};
			}
			const currentUser=await tx.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,depositEnabled:true}});
			if(!currentUser||currentUser.status!=='ACTIVE'||currentUser.accountMode!==AccountMode.REAL||!currentUser.depositEnabled)throw new Error('CRYPTO_DEPOSITS_DISABLED');
			const address=await tx.cryptoDepositAddress.findUnique({where:{id:input.addressId}});
			if(!address||address.status!=='ACTIVE'||address.asset!==selectedAsset||address.network!==selectedNetwork)throw new Error('CRYPTO_ADDRESS_UNAVAILABLE');
			const beneficiary=await tx.withdrawalDestination.findFirst({where:{id:input.beneficiaryId,userId:user.id,accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY},select:{ciphertext:true,iv:true,authTag:true}});
			if(!beneficiary)throw new Error('CRYPTO_BENEFICIARY_UNAVAILABLE');
			const beneficiaryDetails=decryptCryptoDepositBeneficiary(beneficiary);
			if(beneficiaryDetails.cryptocurrency!==selectedAsset||beneficiaryDetails.network!==selectedNetwork)throw new Error('CRYPTO_BENEFICIARY_MISMATCH');
			if(new Prisma.Decimal(input.amount).lt(address.minimumAmount))throw new Error('CRYPTO_DEPOSIT_BELOW_MINIMUM');
			if(address.uniqueMemoRequired&&!input.submittedMemo?.trim())throw new Error('CRYPTO_UNIQUE_MEMO_REQUIRED');
			if(transactionHash){
				const [existingCryptoHash,existingFundingHash]=await Promise.all([
					tx.cryptoDeposit.findFirst({where:{transactionHash:{equals:transactionHash,mode:'insensitive'}},select:{id:true}}),
					tx.fundingRequest.findFirst({where:{type:'DEPOSIT',transactionReference:{equals:transactionHash,mode:'insensitive'}},select:{id:true}}),
				]);
				if(existingCryptoHash||existingFundingHash)throw new Error('CRYPTO_TRANSACTION_ALREADY_SUBMITTED');
			}
			const status=transactionHash?CryptoDepositStatus.PENDING_VERIFICATION:CryptoDepositStatus.SUBMITTED;
			const deposit=await tx.cryptoDeposit.create({data:{
				userId:user.id,addressId:address.id,asset:address.asset,network:address.network,
				receivingAddress:address.address,memo:address.memo,submittedMemo:input.submittedMemo||null,
				amount:new Prisma.Decimal(input.amount),intendedUsdAmount:input.intendedUsdAmount!==undefined?new Prisma.Decimal(input.intendedUsdAmount):null,
				transactionHash:transactionHash||null,confirmations:0,requiredConfirmations:address.requiredConfirmations,
				status,idempotencyKey,userNote:[
					`Depositor full name: ${input.depositorName}`,
					`Source crypto beneficiary: ${beneficiaryDetails.label} (${beneficiaryDetails.cryptocurrency} · ${beneficiaryDetails.network})`,
					`Source wallet address: ${beneficiaryDetails.walletAddress}${beneficiaryDetails.memo?` · Memo: ${beneficiaryDetails.memo}`:''}`,
					input.note||null,
				].filter(Boolean).join('\n'),evidenceKey,
			}});
			await tx.auditLog.create({data:{actorId:user.id,action:'CRYPTO_DEPOSIT_SUBMITTED',entity:'CRYPTO_DEPOSIT',entityId:deposit.id,metadata:{addressId:address.id,asset:address.asset,network:address.network,receivingAddress:address.address,hasMemo:Boolean(address.memo||input.submittedMemo),transactionHashSubmitted:Boolean(transactionHash),depositorName:input.depositorName,amount:deposit.amount.toString(),status,automaticBlockchainVerification:false}}});
			await createNotification(tx,{userId:user.id,type:'DEPOSIT',title:'Crypto deposit request submitted',message:`Your ${address.asset} cryptocurrency deposit request and evidence are awaiting administrator review. No wallet balance has been credited.`,dedupeKey:`crypto-deposit:${deposit.id}:submitted`,relatedEntity:'CRYPTO_DEPOSIT',relatedId:deposit.id,actionUrl:'/wallet?action=DEPOSIT'});
			await notifyActiveAdmins(tx,{type:'DEPOSIT',title:'Crypto deposit evidence awaits review',message:`A ${address.asset} ${address.network} deposit request requires manual review.`,dedupeKey:`crypto-deposit:${deposit.id}:admin`,relatedEntity:'CRYPTO_DEPOSIT',relatedId:deposit.id,actionUrl:'/admin/crypto-deposits'});
			return {deposit,replayed:false};
		},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});
		if(result.replayed){
			await deletePrivateObject('receipt',user.id,evidenceKey);
			evidenceKey=undefined;
			const {evidenceKey:storedEvidenceKey,...deposit}=result.deposit;
			return NextResponse.json({deposit:{...deposit,hasEvidence:Boolean(storedEvidenceKey)},replayed:true},{status:200,headers:{'Cache-Control':'private, no-store'}});
		}
		evidenceKey=undefined;
		const {evidenceKey:storedEvidenceKey,...deposit}=result.deposit;
		return NextResponse.json({deposit:{...deposit,hasEvidence:Boolean(storedEvidenceKey)},replayed:false},{status:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(evidenceKey&&ownerId)await deletePrivateObject('receipt',ownerId,evidenceKey);
		if(error instanceof ZodError)return NextResponse.json({error:'Check the crypto deposit details.'},{status:400});
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='CRYPTO_DEPOSITS_DISABLED')return NextResponse.json({error:'Crypto deposits are available only for an enabled Real account.'},{status:403});
		if(error instanceof Error&&error.message==='CRYPTO_ADDRESS_UNAVAILABLE')return NextResponse.json({error:'That receiving address is unavailable.'},{status:404});
		if(error instanceof Error&&error.message==='CRYPTO_BENEFICIARY_UNAVAILABLE')return NextResponse.json({error:'The selected crypto beneficiary is unavailable.'},{status:404});
		if(error instanceof Error&&error.message==='CRYPTO_BENEFICIARY_MISMATCH')return NextResponse.json({error:'The selected crypto beneficiary must match the cryptocurrency and network.'},{status:400});
		if(error instanceof Error&&error.message==='CRYPTO_DEPOSIT_BELOW_MINIMUM')return NextResponse.json({error:'The submitted amount is below this address minimum.'},{status:400});
		if(error instanceof Error&&error.message==='CRYPTO_UNIQUE_MEMO_REQUIRED')return NextResponse.json({error:'A unique memo or destination tag is required for this address.'},{status:400});
		if(error instanceof Error&&error.message==='CRYPTO_TRANSACTION_ALREADY_SUBMITTED')return NextResponse.json({error:'That transaction hash has already been submitted.'},{status:409});
		if(error instanceof Error&&error.message==='IDEMPOTENCY_KEY_REUSED')return NextResponse.json({error:'This idempotency key was used for another account.'},{status:409});
		if(error instanceof FundingEvidenceError)return NextResponse.json({error:error.message},{status:error.status});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		if(error&&typeof error==='object'&&'code'in error&&String(error.code)==='P2002')return NextResponse.json({error:'This deposit or transaction hash was already submitted.'},{status:409});
		return NextResponse.json({error:'Unable to submit the crypto deposit for review.'},{status:400});
	}
}
