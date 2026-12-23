import {AccountMode,Prisma,WalletOperationStatus,WalletOperationType} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	transaction:vi.fn(),
	assertActiveBankAdmin:vi.fn(),
	createNotification:vi.fn(),
	balance:vi.fn(),
	ensureSystemAccount:vi.fn(),
	ensureUserLedger:vi.fn(),
	getWalletReservations:vi.fn(),
	availableWalletAmount:vi.fn(),
	postDoubleEntry:vi.fn(),
}));

vi.mock('@/lib/db',()=>({db:{$transaction:mocks.transaction}}));
vi.mock('@/lib/platform-bank',()=>({assertActiveBankAdmin:mocks.assertActiveBankAdmin}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification}));
vi.mock('@/lib/ledger',()=>({
	balance:mocks.balance,
	ensureSystemAccount:mocks.ensureSystemAccount,
	ensureUserLedger:mocks.ensureUserLedger,
	postDoubleEntry:mocks.postDoubleEntry,
}));
vi.mock('@/lib/real-wallet-reservations',()=>({
	getWalletReservations:mocks.getWalletReservations,
	availableWalletAmount:mocks.availableWalletAmount,
}));

import {AdminDirectDepositError,createAdminDirectDeposit} from '@/lib/admin-direct-deposits';

const administratorId='admin-1';
const idempotencyKey='123e4567-e89b-42d3-a456-426614174000';
type ModelMock=Record<string,ReturnType<typeof vi.fn>>;
type TransactionMock={
	$queryRaw:ReturnType<typeof vi.fn>;
	user:ModelMock;
	ledgerAccount:ModelMock;
	ledgerTransaction:ModelMock;
	walletOperation:ModelMock;
	auditLog:ModelMock;
};
let currentUser:Record<string,unknown>|null;
let walletBalance:Prisma.Decimal;
let savedOperation:Record<string,unknown>|null;
let savedAudit:Record<string,unknown>|null;
let forceAuditFailure:boolean;
let tx:TransactionMock;

function input(overrides:Record<string,unknown>={}){
	return {adminId:administratorId,userId:'user-1',amount:'25.00',currency:'USD',idempotencyKey,...overrides} as Parameters<typeof createAdminDirectDeposit>[0];
}

beforeEach(()=>{
	vi.clearAllMocks();
	walletBalance=new Prisma.Decimal('100.00');
	savedOperation=null;
	savedAudit=null;
	forceAuditFailure=false;
	currentUser={
		id:'user-1',name:'Member Name',firstName:'Member',middleName:null,lastName:'Name',
		email:'member@example.test',aureviaExchangeId:'AVR-123',role:'USER',status:'ACTIVE',
		accountMode:AccountMode.REAL,accountRestricted:false,depositEnabled:true,
	};
	tx={
		$queryRaw:vi.fn().mockResolvedValue([]),
		user:{findUnique:vi.fn(async()=>currentUser)},
		ledgerAccount:{findFirst:vi.fn().mockResolvedValue({id:'user-account'})},
		ledgerTransaction:{findUniqueOrThrow:vi.fn().mockResolvedValue({id:'ledger-transaction'})},
		walletOperation:{
			findUnique:vi.fn(async({where}:{where:{idempotencyKey:string}})=>savedOperation?.idempotencyKey===where.idempotencyKey?savedOperation:null),
			create:vi.fn(async({data}:{data:Record<string,unknown>})=>{
				savedOperation={id:'operation-1',...data,createdAt:new Date('2026-12-20T09:00:00Z')};
				return savedOperation;
			}),
		},
		auditLog:{
			findFirst:vi.fn(async()=>savedAudit),
			create:vi.fn(async({data}:{data:Record<string,unknown>})=>{
				if(forceAuditFailure)throw new Error('AUDIT_WRITE_FAILED');
				savedAudit={id:'audit-1',...data};
				return savedAudit;
			}),
		},
	};
	mocks.transaction.mockImplementation(async(callback:(transaction:unknown)=>Promise<unknown>,_options:unknown)=>{
		const previousBalance=walletBalance;
		const previousOperation=savedOperation;
		const previousAudit=savedAudit;
		try{return await callback(tx)}catch(error){
			walletBalance=previousBalance;
			savedOperation=previousOperation;
			savedAudit=previousAudit;
			throw error;
		}
	});
	mocks.assertActiveBankAdmin.mockResolvedValue(undefined);
	mocks.createNotification.mockResolvedValue(undefined);
	mocks.balance.mockImplementation(async(_transaction:unknown,accountId:string)=>accountId==='user-account'?walletBalance:new Prisma.Decimal(0));
	mocks.ensureSystemAccount.mockResolvedValue({id:'clearing-account'});
	mocks.ensureUserLedger.mockResolvedValue({id:'user-account'});
	mocks.getWalletReservations.mockResolvedValue({buy:new Prisma.Decimal(0),sell:new Prisma.Decimal(0),withdrawals:new Prisma.Decimal(0),unboundedBuyReservation:false});
	mocks.availableWalletAmount.mockImplementation((current:Prisma.Decimal)=>current);
	mocks.postDoubleEntry.mockImplementation(async(_transaction:unknown,args:{amount:Prisma.Decimal|string})=>{
		walletBalance=walletBalance.plus(args.amount);
	});
});

describe('administrative direct wallet deposits',()=>{
	it('posts a balanced, auditable credit and notifies the intended wallet owner',async()=>{
		const result=await createAdminDirectDeposit(input());
		expect(result).toMatchObject({
			user:{id:'user-1',email:'member@example.test'},
			previousBalance:'100',
			newBalance:'125',
			previousAvailableBalance:'100',
			newAvailableBalance:'125',
			replayed:false,
		});
		expect(mocks.postDoubleEntry).toHaveBeenCalledWith(tx,expect.objectContaining({
			reference:expect.stringMatching(/^ADMIN_DIRECT_DEPOSIT:/),
			description:'Administrative Deposit',
			debitAccountId:'clearing-account',
			creditAccountId:'user-account',
			amount:new Prisma.Decimal('25'),
		}));
		expect(savedOperation).toMatchObject({
			userId:'user-1',
			type:WalletOperationType.ADMIN_DIRECT_DEPOSIT,
			status:WalletOperationStatus.COMPLETED,
			currency:'USD',
			ledgerTransactionId:'ledger-transaction',
		});
		expect(savedAudit).toMatchObject({
			actorId:administratorId,
			action:'ADMIN_DIRECT_DEPOSIT',
			metadata:expect.objectContaining({previousBalance:'100',newBalance:'125',internalLedgerOnly:true}),
		});
		expect(mocks.createNotification).toHaveBeenCalledWith(tx,expect.objectContaining({
			userId:'user-1',
			title:'Administrative deposit received',
			message:expect.stringContaining(result.operation.reference),
		}));
	});

	it('credits the explicitly selected user rather than the administrator or another account',async()=>{
		currentUser={...currentUser,id:'recipient-2'};
		mocks.ensureUserLedger.mockResolvedValue({id:'recipient-wallet'});
		mocks.balance.mockImplementation(async(_transaction:unknown,accountId:string)=>accountId==='recipient-wallet'?walletBalance:new Prisma.Decimal(0));
		const result=await createAdminDirectDeposit(input({userId:'recipient-2'}));
		expect(result.user.id).toBe('recipient-2');
		expect(mocks.ensureUserLedger).toHaveBeenCalledWith(tx,'recipient-2',AccountMode.REAL,'USD');
		expect(mocks.postDoubleEntry).toHaveBeenCalledWith(tx,expect.objectContaining({creditAccountId:'recipient-wallet'}));
		expect(mocks.createNotification).toHaveBeenCalledWith(tx,expect.objectContaining({userId:'recipient-2'}));
	});

	it('replays the committed result for the same key without posting another credit',async()=>{
		const first=await createAdminDirectDeposit(input({reason:'Support correction',internalReference:'CASE-42'}));
		const second=await createAdminDirectDeposit(input({reason:'Support correction',internalReference:'CASE-42'}));
		expect(second).toMatchObject({replayed:true,operation:{reference:first.operation.reference}});
		expect(mocks.postDoubleEntry).toHaveBeenCalledOnce();
		expect(tx.walletOperation.create).toHaveBeenCalledOnce();
	});

	it('rejects reusing a request key for a different recipient or amount',async()=>{
		await createAdminDirectDeposit(input());
		await expect(createAdminDirectDeposit(input({amount:'26.00'}))).rejects.toMatchObject({code:'IDEMPOTENCY_KEY_REUSED'});
		expect(mocks.postDoubleEntry).toHaveBeenCalledOnce();
	});

	it.each(['0','-1','abc','1000001','1.001','1e3',''])('rejects invalid or excessive amount %s before opening a transaction',async amount=>{
		await expect(createAdminDirectDeposit(input({amount}))).rejects.toBeInstanceOf(AdminDirectDepositError);
		expect(mocks.transaction).not.toHaveBeenCalled();
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('rejects malformed or unavailable wallet currencies',async()=>{
		await expect(createAdminDirectDeposit(input({currency:'US'}))).rejects.toMatchObject({code:'INVALID_CURRENCY'});
		tx.ledgerAccount.findFirst.mockResolvedValue(null);
		await expect(createAdminDirectDeposit(input({currency:'EUR'}))).rejects.toMatchObject({code:'WALLET_CURRENCY_UNAVAILABLE'});
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('rejects missing and ineligible customer accounts',async()=>{
		currentUser=null;
		await expect(createAdminDirectDeposit(input())).rejects.toMatchObject({code:'CUSTOMER_ACCOUNT_REQUIRED'});
		currentUser={id:'user-1',role:'ADMIN',status:'ACTIVE',accountMode:AccountMode.REAL,accountRestricted:false,depositEnabled:true};
		await expect(createAdminDirectDeposit(input())).rejects.toMatchObject({code:'CUSTOMER_ACCOUNT_REQUIRED'});
		currentUser={id:'user-1',role:'USER',status:'FROZEN',accountMode:AccountMode.REAL,accountRestricted:false,depositEnabled:true};
		await expect(createAdminDirectDeposit(input())).rejects.toMatchObject({code:'ACCOUNT_NOT_ACTIVE'});
		currentUser={...currentUser,status:'ACTIVE',accountRestricted:true};
		await expect(createAdminDirectDeposit(input())).rejects.toMatchObject({code:'ACCOUNT_RESTRICTED'});
		currentUser={...currentUser,accountRestricted:false,depositEnabled:false};
		await expect(createAdminDirectDeposit(input())).rejects.toMatchObject({code:'DEPOSITS_DISABLED'});
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
	});

	it('requires the single authorized administrator before touching the ledger',async()=>{
		mocks.assertActiveBankAdmin.mockRejectedValue(new Error('PRIMARY_ADMIN_REQUIRED'));
		await expect(createAdminDirectDeposit(input())).rejects.toThrow('PRIMARY_ADMIN_REQUIRED');
		expect(mocks.postDoubleEntry).not.toHaveBeenCalled();
		expect(tx.walletOperation.create).not.toHaveBeenCalled();
	});

	it('serializes competing credits and locks the target wallet account',async()=>{
		let queue=Promise.resolve();
		mocks.transaction.mockImplementation(async(callback:(transaction:unknown)=>Promise<unknown>,_options:{isolationLevel:string})=>{
			const previous=queue;
			let release!:()=>void;
			queue=new Promise<void>(resolve=>{release=resolve});
			await previous;
			try{return await callback(tx)}finally{release()}
		});
		await Promise.all([
			createAdminDirectDeposit(input({amount:'10.00'})),
			createAdminDirectDeposit(input({amount:'20.00',idempotencyKey:'223e4567-e89b-42d3-a456-426614174000'})),
		]);
		expect(walletBalance.toString()).toBe('130');
		expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function),expect.objectContaining({
			isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
		}));
		expect(tx.$queryRaw).toHaveBeenCalledTimes(6);
	});

	it('rolls back the ledger credit and operation if the immutable audit record fails',async()=>{
		forceAuditFailure=true;
		await expect(createAdminDirectDeposit(input())).rejects.toThrow('AUDIT_WRITE_FAILED');
		expect(walletBalance.toString()).toBe('100');
		expect(savedOperation).toBeNull();
		expect(savedAudit).toBeNull();
		expect(mocks.createNotification).not.toHaveBeenCalled();
	});
});
