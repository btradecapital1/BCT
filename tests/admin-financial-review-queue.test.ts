import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireAdmin:vi.fn(),
	fundingFindMany:vi.fn(),
	bankOperationFindMany:vi.fn(),
	cryptoDepositFindMany:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireAdmin:mocks.requireAdmin}));
vi.mock('@/lib/db',()=>({db:{
	fundingRequest:{findMany:mocks.fundingFindMany},
	bankOperation:{findMany:mocks.bankOperationFindMany},
	cryptoDeposit:{findMany:mocks.cryptoDepositFindMany},
}}));

import {GET} from '@/app/api/admin/reviews/financial/route';

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireAdmin.mockResolvedValue({id:'admin-1',role:'ADMIN'});
	mocks.fundingFindMany.mockResolvedValue([]);
	mocks.bankOperationFindMany.mockResolvedValue([]);
	mocks.cryptoDepositFindMany.mockResolvedValue([]);
});

describe('administrator financial action queue',()=>{
	it('returns only staged finance queues to the authorized administrator',async()=>{
		const response=await GET();
		const body=await response.json();

		expect(response.status).toBe(200);
		expect(body).toEqual({
			deposits:[],
			withdrawalApprovals:[],
			withdrawalCompletions:[],
			bankOperations:[],
			cryptoDeposits:[],
		});
		expect(mocks.fundingFindMany).toHaveBeenCalledTimes(3);
		expect(mocks.bankOperationFindMany).toHaveBeenCalledOnce();
		expect(mocks.cryptoDepositFindMany).toHaveBeenCalledOnce();
	});

	it('denies non-administrator accounts without querying staged financial records',async()=>{
		mocks.requireAdmin.mockRejectedValue(new Error('FORBIDDEN'));

		const response=await GET();

		expect(response.status).toBe(403);
		expect(mocks.fundingFindMany).not.toHaveBeenCalled();
		expect(mocks.bankOperationFindMany).not.toHaveBeenCalled();
		expect(mocks.cryptoDepositFindMany).not.toHaveBeenCalled();
	});
});
