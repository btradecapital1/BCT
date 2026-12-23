import {AccountMode,FundingStatus,FundingType,Prisma} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),userFindUnique:vi.fn(),transaction:vi.fn(),
	ensureUserLedger:vi.fn(),balance:vi.fn(),roundUsdAmount:vi.fn(),getRealWithdrawableBalance:vi.fn(),
	validateWithdrawal:vi.fn(),createNotification:vi.fn(),
	notifyActiveAdmins:vi.fn(),sendSupportEmail:vi.fn(),rateLimit:vi.fn(),
	ledgerAccountFindMany:vi.fn(),fundingRequestFindMany:vi.fn(),ledgerTransactionFindMany:vi.fn(),auditLogFindMany:vi.fn(),
	getRealWalletReservations:vi.fn(),availableWalletAmount:vi.fn(),lockRealWalletCurrencies:vi.fn(),
	decryptWithdrawalBeneficiary:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({authFailureStatus:()=>null,requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	$transaction:mocks.transaction,
	ledgerAccount:{findMany:mocks.ledgerAccountFindMany},
	fundingRequest:{findMany:mocks.fundingRequestFindMany},
	ledgerTransaction:{findMany:mocks.ledgerTransactionFindMany},
	auditLog:{findMany:mocks.auditLogFindMany},
}}));
vi.mock('@/lib/ledger',()=>({balance:mocks.balance,ensureUserLedger:mocks.ensureUserLedger,roundUsdAmount:mocks.roundUsdAmount}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification,notifyActiveAdmins:mocks.notifyActiveAdmins}));
vi.mock('@/lib/email',()=>({
	emailDeliveryStatus:(delivery:{sent:boolean;reason?:string})=>delivery.sent?'sent':delivery.reason==='not-configured'?'not-configured':'failed',
	sendSupportEmail:mocks.sendSupportEmail,
}));
vi.mock('@/lib/production-policy',()=>({validateWithdrawal:mocks.validateWithdrawal}));
vi.mock('@/lib/real-withdrawals',()=>({getRealWithdrawableBalance:mocks.getRealWithdrawableBalance}));
vi.mock('@/lib/real-wallet-reservations',()=>({
	getRealWalletReservations:mocks.getRealWalletReservations,
	availableWalletAmount:mocks.availableWalletAmount,
	lockRealWalletCurrencies:mocks.lockRealWalletCurrencies,
}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:mocks.rateLimit}));
vi.mock('@/lib/distributed-rate-limit',()=>({
	distributedRateLimit:async(key:string,max:number,windowMs:number)=>mocks.rateLimit(key,max,windowMs),
}));
vi.mock('@/lib/serializers',()=>({jsonSafe:(value:unknown)=>value}));
vi.mock('@/lib/platform-bank',()=>({assertBankAccountActive:vi.fn().mockResolvedValue(undefined)}));
vi.mock('@/lib/withdrawal-beneficiary',()=>({decryptWithdrawalBeneficiary:mocks.decryptWithdrawalBeneficiary}));

import {GET,POST} from '@/app/api/wallet/route';

const key='dc34ab2c-2049-49bd-8a2c-6a88935552de';
type MockModel=Record<string,ReturnType<typeof vi.fn>>;
type TransactionMock={
	$queryRaw:ReturnType<typeof vi.fn>;
	user:MockModel;
	fundingRequest:MockModel;
	withdrawalDestination:MockModel;
	securitySession:MockModel;
	auditLog:MockModel;
};
let tx:TransactionMock;
let storedRequest:Record<string,unknown>|null;

function request(idempotencyKey=key){
	return new Request('https://aurevia.test/api/wallet',{
		method:'POST',
		headers:{'content-type':'application/json','Idempotency-Key':idempotencyKey},
		body:JSON.stringify({type:FundingType.WITHDRAWAL,amount:30000,currency:'USD',withdrawalDestinationId:'destination-1'}),
	});
}
function walletRequest(accountMode?:AccountMode){
	return new Request(`https://aurevia.test/api/wallet${accountMode?`?accountMode=${accountMode}`:''}`);
}

beforeEach(()=>{
	vi.clearAllMocks();
	storedRequest=null;
	mocks.requireUser.mockResolvedValue({id:'user-1',sessionHash:'a'.repeat(64)});
	mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE',depositEnabled:true,withdrawalEnabled:true,accountRestricted:false});
	mocks.ensureUserLedger.mockResolvedValue({id:'user-ledger'});
	mocks.balance.mockResolvedValue(new Prisma.Decimal('100000'));
	mocks.roundUsdAmount.mockImplementation((value:number|string)=>new Prisma.Decimal(value));
	mocks.getRealWithdrawableBalance.mockResolvedValue(new Prisma.Decimal('100000'));
	mocks.validateWithdrawal.mockReturnValue(undefined);
	mocks.createNotification.mockResolvedValue(undefined);
	mocks.notifyActiveAdmins.mockResolvedValue(undefined);
	mocks.sendSupportEmail.mockResolvedValue({sent:false,reason:'not-configured'});
	mocks.ledgerAccountFindMany.mockResolvedValue([{id:'usd-account',currency:'USD'}]);
	mocks.fundingRequestFindMany.mockResolvedValue([]);
	mocks.ledgerTransactionFindMany.mockResolvedValue([]);
	mocks.auditLogFindMany.mockResolvedValue([]);
	mocks.getRealWalletReservations.mockRejectedValue(new Error('reservation schema unavailable'));
	mocks.availableWalletAmount.mockReturnValue(new Prisma.Decimal('1000'));
	mocks.lockRealWalletCurrencies.mockResolvedValue([]);
	mocks.decryptWithdrawalBeneficiary.mockReturnValue({currency:'USD'});
	tx={
		$queryRaw:vi.fn().mockResolvedValue([]),
		user:{
			findUnique:vi.fn().mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE'}),
			findUniqueOrThrow:vi.fn().mockResolvedValue({kycStatus:'APPROVED',depositEnabled:true,withdrawalEnabled:true,accountRestricted:false,kyc:{submittedAt:new Date()},kycDocuments:[{id:'approved-id'}]}),
		},
		fundingRequest:{
			findUnique:vi.fn(async()=>null),
			aggregate:vi.fn().mockResolvedValue({_sum:{amount:new Prisma.Decimal(0)}}),
			create:vi.fn(async({data}:{data:Record<string,unknown>})=>{
				storedRequest={id:'withdrawal-1',...data,status:FundingStatus.PENDING_REVIEW,createdAt:new Date(),updatedAt:new Date()};
				const response={...storedRequest};
				delete response.withdrawalDestinationSnapshot;
				return response;
			}),
		},
		withdrawalDestination:{findFirst:vi.fn().mockResolvedValue({
			id:'destination-1',type:'BANK_TRANSFER',nickname:'E2E Recipient',countryCode:'US',network:null,asset:null,
			maskedLabel:'Example Bank · ••••7890',ciphertext:'encrypted-details',iv:'encrypted-iv',authTag:'encrypted-tag',
		})},
		securitySession:{updateMany:vi.fn().mockResolvedValue({count:1})},
		auditLog:{create:vi.fn().mockResolvedValue({})},
	};
	mocks.transaction.mockImplementation(async(callback:(value:unknown)=>Promise<unknown>)=>callback(tx));
});

describe('internal wallet funding requests',()=>{
	it('rejects wallet data requests for a mode other than the authenticated account mode',async()=>{
		const response=await GET(walletRequest(AccountMode.DEMO));

		expect(response.status).toBe(409);
		expect(mocks.ensureUserLedger).not.toHaveBeenCalled();
	});

	it('rejects a withdrawal when no fresh authentication marker exists',async()=>{
		tx.securitySession.updateMany.mockResolvedValueOnce({count:0});
		const response=await POST(request('missing-fresh-authentication'));

		expect(response.status).toBe(428);
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});

	it('rejects legacy JSON deposit requests in favor of evidence-first submissions',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/wallet',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':'deposit-rate-limited'},
			body:JSON.stringify({type:FundingType.DEPOSIT,amount:100,currency:'USD'}),
		}));

		expect(response.status).toBe(409);
		expect((await response.json()).error).toContain('evidence-first');
		expect(mocks.rateLimit).not.toHaveBeenCalled();
		expect(mocks.transaction).not.toHaveBeenCalled();
	});

	it('rejects legacy JSON deposit references without entering the funding transaction',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/wallet',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':'new-deposit-reference-key'},
			body:JSON.stringify({type:FundingType.DEPOSIT,amount:100,currency:'USD',reference:'  Bank-Reference-123  '}),
		}));

		expect(response.status).toBe(409);
		expect((await response.json()).error).toContain('evidence-first');
		expect(mocks.transaction).not.toHaveBeenCalled();
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});

	it('creates a ledger-only withdrawal request with an owner-scoped encrypted beneficiary snapshot',async()=>{
		const response=await POST(request());
		const body=await response.json();
		expect(response.status).toBe(201);
		expect(body.withdrawalDestination).toBeNull();
		expect(storedRequest).toMatchObject({
			method:'Internal Real withdrawal request',
			paymentMethodId:null,
			transactionReference:null,
			network:null,
			withdrawalDestinationId:'destination-1',
			withdrawalDestinationSnapshot:{create:{
				type:'BANK_TRANSFER',nickname:'E2E Recipient',countryCode:'US',
				maskedLabel:'Example Bank · ••••7890',ciphertext:'encrypted-details',
			}},
		});

		expect(JSON.stringify(body)).not.toMatch(/bank|crypto|bitcoin/i);
	});

	it('rejects a beneficiary whose currency does not match the USD wallet',async()=>{
		mocks.decryptWithdrawalBeneficiary.mockReturnValueOnce({currency:'EUR'});
		const response=await POST(request('currency-mismatch'));

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('does not match');
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});

	it('returns an idempotent replay without creating another request',async()=>{
		const existing={id:'withdrawal-1',userId:'user-1',accountMode:AccountMode.REAL,type:FundingType.WITHDRAWAL,amount:new Prisma.Decimal(30000),currency:'USD',paymentMethodId:null,transactionReference:null,referenceInfo:null,senderInfo:null,destinationInfo:null,network:null,note:null,withdrawalDestinationId:'destination-1',receiptKey:null};
		tx.fundingRequest.findUnique.mockResolvedValue(existing);
		const response=await POST(request());
		expect(response.status).toBe(200);
		expect((await response.json()).id).toBe(existing.id);
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});

	it('rejects legacy bank, crypto, and payment-reference fields on new requests',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/wallet',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':'btc-deposit-rejected'},
			body:JSON.stringify({type:FundingType.WITHDRAWAL,amount:30000,currency:'USD',withdrawalDestinationId:'legacy-destination',destinationConfirmed:true,network:'BITCOIN_MAINNET'}),
		}));

		expect(response.status).toBe(400);
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});

	it('rejects a withdrawal below the configured $30,000 minimum',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/wallet',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':'small-withdrawal-rejected'},
			body:JSON.stringify({type:FundingType.WITHDRAWAL,amount:29999.99,currency:'USD'}),
		}));

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('$30,000');
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});

	it('rejects a withdrawal above the configured $300,000 maximum',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/wallet',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':'large-withdrawal-rejected'},
			body:JSON.stringify({type:FundingType.WITHDRAWAL,amount:300000.01,currency:'USD'}),
		}));

		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('$300,000');
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});

	it('requires the full withdrawal amount plus a $300 remaining balance',async()=>{
		mocks.getRealWithdrawableBalance.mockResolvedValue(new Prisma.Decimal('30299.99'));
		const response=await POST(request('reserve-not-met'));

		expect(response.status).toBe(409);
		expect((await response.json()).error).toContain('$300');
		expect(tx.fundingRequest.create).not.toHaveBeenCalled();
	});
});

describe('wallet GET degraded history handling',()=>{
	it('returns balance-only data without waiting for wallet history queries',async()=>{
		mocks.userFindUnique.mockResolvedValue({
			accountMode:AccountMode.REAL,
			status:'ACTIVE',
			aureviaExchangeId:'AUREVIA-TEST',
		});
		mocks.ensureUserLedger.mockResolvedValue({id:'usd-account',currency:'USD'});
		mocks.balance.mockResolvedValue(new Prisma.Decimal('1250.25'));
		mocks.getRealWithdrawableBalance.mockResolvedValue(new Prisma.Decimal('875.25'));

		const response=await GET(new Request('https://aurevia.test/api/wallet?balanceOnly=1'));
		const payload=await response.json();

		expect(response.status).toBe(200);
		expect(payload.accountMode).toBe(AccountMode.REAL);
		expect(payload.balance.toString()).toBe('1250.25');
		expect(payload.withdrawableBalance.toString()).toBe('875.25');
		expect(mocks.fundingRequestFindMany).not.toHaveBeenCalled();
		expect(mocks.ledgerTransactionFindMany).not.toHaveBeenCalled();
		expect(mocks.auditLogFindMany).not.toHaveBeenCalled();
	});

	it('returns the authoritative ledger balance when auxiliary reservation queries fail',async()=>{
		mocks.requireUser.mockResolvedValue({id:'user-1',sessionHash:'a'.repeat(64)});
		mocks.userFindUnique.mockResolvedValue({
			accountMode:AccountMode.REAL,
			status:'ACTIVE',
			aureviaExchangeId:'AUREVIA-TEST',
		});
		mocks.ensureUserLedger.mockResolvedValue({id:'usd-account',currency:'USD'});
		mocks.balance.mockResolvedValue(new Prisma.Decimal('1250.25'));

		const response=await GET(walletRequest());
		const payload=await response.json();

		expect(response.status).toBe(200);
		expect(payload.accountMode).toBe(AccountMode.REAL);
		expect(payload.balance).toBe('1250.25');
		expect(payload.balances).toEqual([
			expect.objectContaining({
				currency:'USD',
				balance:'1250.25',
				availableBalance:null,
			}),
		]);
	});
});
