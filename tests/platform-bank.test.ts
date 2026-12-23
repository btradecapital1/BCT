import {BankOperationDirection,BankOperationStatus,BankOperationType,EntryType,Prisma,UserStatus} from '@prisma/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {assertBankAccountActive,createBankOperationRequest,ensureBankAccount,ensureBankLedger,getTreasuryAvailable,reviewBankOperation} from '@/lib/platform-bank';

describe('internal platform bank ledger controls',()=>{
	beforeEach(()=>vi.stubEnv('ADMIN_EMAIL','admin@example.test'));
	afterEach(()=>vi.unstubAllEnvs());

	it('blocks frozen and closed bank accounts before wallet outflows',async()=>{
		const tx={
			bankAccount:{findUnique:vi.fn().mockResolvedValueOnce({status:'FROZEN'}).mockResolvedValueOnce({status:'CLOSED'})},
		} as unknown as Prisma.TransactionClient;
		await expect(assertBankAccountActive(tx,'user-1')).rejects.toThrow('BANK_ACCOUNT_FROZEN');
		await expect(assertBankAccountActive(tx,'user-1')).rejects.toThrow('BANK_ACCOUNT_CLOSED');
	});
	it('creates each customer bank account once during concurrent first access',async()=>{
		const createMany=vi.fn().mockResolvedValue({count:1});
		const findUniqueOrThrow=vi.fn().mockResolvedValue({id:'bank-account',userId:'user-1'});
		const tx={bankAccount:{createMany,findUniqueOrThrow}} as unknown as Prisma.TransactionClient;

		await expect(ensureBankAccount(tx,'user-1')).resolves.toEqual({id:'bank-account',userId:'user-1'});

		expect(createMany).toHaveBeenCalledWith({
			data:[{userId:'user-1',accountIdentifier:expect.stringMatching(/^AVR-[A-F0-9]{20}$/)}],
			skipDuplicates:true,
		});
		expect(findUniqueOrThrow).toHaveBeenCalledWith({where:{userId:'user-1'}});
	});
	it('creates a separate zero-opening REAL bank ledger for each customer',async()=>{
		const createMany=vi.fn().mockResolvedValue({count:1});
		const findUniqueOrThrow=vi.fn().mockResolvedValue({id:'bank-ledger'});
		const tx={ledgerAccount:{createMany,findUniqueOrThrow}} as unknown as Prisma.TransactionClient;

		await expect(ensureBankLedger(tx,'user-1','usd')).resolves.toEqual({id:'bank-ledger'});

		expect(createMany).toHaveBeenCalledWith({
			data:[{
				userId:'user-1',
				accountMode:'REAL',
				code:'BANK:user-1:REAL:USD',
				name:'Aurevia Bank account user-1 USD',
				currency:'USD',
			}],
			skipDuplicates:true,
		});
		expect(findUniqueOrThrow).toHaveBeenCalledWith({where:{code:'BANK:user-1:REAL:USD'}});
	});
	it('calculates treasury funds using debit-normal accounting',async()=>{
		const tx={
			ledgerAccount:{
				upsert:vi.fn().mockResolvedValue({id:'treasury'}),
				findUniqueOrThrow:vi.fn().mockResolvedValue({startingBalance:new Prisma.Decimal('10.00'),currency:'USD'}),
			},
			ledgerEntry:{groupBy:vi.fn().mockResolvedValue([
				{type:EntryType.DEBIT,_sum:{amount:new Prisma.Decimal('100.00')}},
				{type:EntryType.CREDIT,_sum:{amount:new Prisma.Decimal('25.00')}},
			])},
		} as unknown as Prisma.TransactionClient;

		await expect(getTreasuryAvailable(tx,'USD')).resolves.toEqual(new Prisma.Decimal('85.00'));
	});

	it('allows the single authorized administrator to review and post an internal operation they initiated',async()=>{
		const operation={
			id:'operation-1',
			status:BankOperationStatus.PENDING,
			initiatedById:'admin-1',
			type:BankOperationType.TREASURY_FUNDING,
			direction:null,
			currency:'USD',
			amount:new Prisma.Decimal('20.00'),
			sourceClassification:'AUTHORIZED_CAPITAL',
			reason:'Authorized internal capital entry',
			reference:'BANK:operation-1',
			userId:null,
		};
		const tx={
			user:{findUnique:vi.fn().mockResolvedValue({id:'admin-1',email:'admin@example.test',role:'ADMIN',status:UserStatus.ACTIVE}),count:vi.fn().mockResolvedValue(1)},
			bankOperation:{findUnique:vi.fn().mockResolvedValue(operation),update:vi.fn().mockResolvedValue({...operation,status:BankOperationStatus.POSTED})},
			ledgerTransaction:{create:vi.fn().mockResolvedValue({id:'ledger-transaction-1'})},
			ledgerAccount:{upsert:vi.fn().mockResolvedValue({id:'system-account'})},
			auditLog:{create:vi.fn().mockResolvedValue({})},
		} as unknown as Prisma.TransactionClient;

		await expect(reviewBankOperation(tx,'operation-1','admin-1','APPROVE')).resolves.toMatchObject({operation:{status:BankOperationStatus.POSTED},replayed:false});
		expect(tx.ledgerTransaction.create).toHaveBeenCalledOnce();
	});

	it('rejects a secondary REVIEWER account from posting internal operations',async()=>{
		const tx={
			user:{findUnique:vi.fn().mockResolvedValue({id:'reviewer-1',email:'reviewer@example.test',role:'REVIEWER',status:UserStatus.ACTIVE})},
			bankOperation:{findUnique:vi.fn()},
			ledgerTransaction:{create:vi.fn()},
		} as unknown as Prisma.TransactionClient;

		await expect(reviewBankOperation(tx,'operation-1','reviewer-1','APPROVE')).rejects.toThrow('ADMIN_ACCOUNT_REQUIRED');
		expect(tx.ledgerTransaction.create).not.toHaveBeenCalled();
	});

	it('prevents a reviewer from approving their own staged operation',async()=>{
		const operation={id:'operation-1',status:BankOperationStatus.PENDING,initiatedById:'reviewer-1'};
		const tx={
			user:{findUnique:vi.fn().mockResolvedValue({id:'reviewer-1',role:'REVIEWER',status:UserStatus.ACTIVE})},
			bankOperation:{findUnique:vi.fn().mockResolvedValue(operation)},
			ledgerTransaction:{create:vi.fn()},
		} as unknown as Prisma.TransactionClient;

		await expect(reviewBankOperation(tx,'operation-1','reviewer-1','APPROVE')).rejects.toThrow('ADMIN_ACCOUNT_REQUIRED');
		expect(tx.ledgerTransaction.create).not.toHaveBeenCalled();
	});

	it('treats a repeated operation approval as an idempotent replay',async()=>{
		const operation={id:'operation-1',status:BankOperationStatus.POSTED,initiatedById:'admin-1'};
		const tx={
			user:{findUnique:vi.fn().mockResolvedValue({id:'admin-1',email:'admin@example.test',role:'ADMIN',status:UserStatus.ACTIVE}),count:vi.fn().mockResolvedValue(1)},
			bankOperation:{findUnique:vi.fn().mockResolvedValue(operation)},
			ledgerTransaction:{create:vi.fn()},
		} as unknown as Prisma.TransactionClient;

		await expect(reviewBankOperation(tx,'operation-1','admin-1','APPROVE')).resolves.toMatchObject({operation,replayed:true});
		expect(tx.ledgerTransaction.create).not.toHaveBeenCalled();
	});

	it('replays an identical operation request but rejects key reuse with changed details',async()=>{
		const existing={
			id:'operation-1',
			type:BankOperationType.TREASURY_ADJUSTMENT,
			direction:BankOperationDirection.INCREASE,
			userId:null,
			amount:new Prisma.Decimal('20.00'),
			currency:'USD',
			sourceClassification:'INTERNAL_ADJUSTMENT',
			reason:'Approved internal accounting adjustment',
			initiatedById:'admin-1',
			status:BankOperationStatus.PENDING,
		};
		const tx={
			user:{findUnique:vi.fn().mockResolvedValue({id:'admin-1',email:'admin@example.test',role:'ADMIN',status:UserStatus.ACTIVE}),count:vi.fn().mockResolvedValue(1)},
			bankOperation:{findUnique:vi.fn().mockResolvedValue(existing),create:vi.fn()},
		} as unknown as Prisma.TransactionClient;
		const request={
			type:BankOperationType.TREASURY_ADJUSTMENT,
			direction:BankOperationDirection.INCREASE,
			amount:'20.00',
			currency:'usd',
			sourceClassification:'internal_adjustment',
			reason:'Approved internal accounting adjustment',
			idempotencyKey:'request-key',
			initiatedById:'admin-1',
		};

		await expect(createBankOperationRequest(tx,request)).resolves.toEqual({operation:existing,replayed:true});
		await expect(createBankOperationRequest(tx,{...request,amount:'21.00'})).rejects.toThrow('IDEMPOTENCY_KEY_REUSED');
		expect(tx.bankOperation.create).not.toHaveBeenCalled();
	});

	it('requires the adjustment direction only for treasury adjustments',async()=>{
		const tx={
			user:{findUnique:vi.fn().mockResolvedValue({id:'admin-1',email:'admin@example.test',role:'ADMIN',status:UserStatus.ACTIVE}),count:vi.fn().mockResolvedValue(1)},
			bankOperation:{findUnique:vi.fn()},
		} as unknown as Prisma.TransactionClient;

		await expect(createBankOperationRequest(tx,{
			type:BankOperationType.TREASURY_FUNDING,
			direction:BankOperationDirection.INCREASE,
			amount:'20.00',
			currency:'USD',
			sourceClassification:'AUTHORIZED_CAPITAL',
			reason:'Authorized internal capital entry',
			idempotencyKey:'funding-key',
			initiatedById:'admin-1',
		})).rejects.toThrow('INVALID_OPERATION_DIRECTION');
	});
});
