import {AccountMode,EntryType,Prisma} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({accountFindMany:vi.fn(),transactionFindMany:vi.fn()}));

vi.mock('@/lib/db',()=>({db:{
	ledgerAccount:{findMany:mocks.accountFindMany},
	ledgerTransaction:{findMany:mocks.transactionFindMany},
}}));

import {getWalletLedgerActivity} from '@/lib/wallet-history';

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.accountFindMany.mockResolvedValue([{id:'user-wallet'}]);
	mocks.transactionFindMany.mockResolvedValue([{
		id:'ledger-transaction-1',
		reference:'ADMIN_DIRECT_DEPOSIT:committed-transaction',
		description:'Administrative Deposit · Support goodwill credit',
		createdAt:new Date('2026-12-20T08:30:00Z'),
		entries:[{type:EntryType.CREDIT,amount:new Prisma.Decimal('25.00'),account:{currency:'USD'}}],
	}]);
});

describe('administrative deposits in user wallet history',()=>{
	it('shows the posted credit, amount, description, and transaction reference',async()=>{
		const activity=await getWalletLedgerActivity('user-1',AccountMode.REAL);
		expect(activity).toHaveLength(1);
		expect(activity[0]).toMatchObject({
			reference:'ADMIN_DIRECT_DEPOSIT:committed-transaction',
			description:'Administrative Deposit · Support goodwill credit',
			accountMode:AccountMode.REAL,
			currency:'USD',
			direction:'IN',
			amount:new Prisma.Decimal('25.00'),
			netAmount:new Prisma.Decimal('25.00'),
		});
		expect(mocks.transactionFindMany).toHaveBeenCalledWith(expect.objectContaining({
			where:expect.objectContaining({accountMode:AccountMode.REAL,entries:{some:{accountId:{in:['user-wallet']}}}}),
		}));
	});
});
