import {FundingStatus,FundingType} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireAdmin:vi.fn(),
	transaction:vi.fn(),
	createNotification:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireAdmin:mocks.requireAdmin}));
vi.mock('@/lib/db',()=>({db:{$transaction:mocks.transaction}}));
vi.mock('@/lib/notifications',()=>({createNotification:mocks.createNotification}));

import {PATCH} from '@/app/api/admin/funding/[id]/route';

let status:FundingStatus;
let tx:{
	fundingRequest:{
		findUnique:ReturnType<typeof vi.fn>;
		updateMany:ReturnType<typeof vi.fn>;
		findUniqueOrThrow:ReturnType<typeof vi.fn>;
	};
	auditLog:{create:ReturnType<typeof vi.fn>};
};

function request(confirmation='CANCEL'){
	return new Request('https://aurevia.test/api/admin/funding/funding-1',{
		method:'PATCH',
		headers:{'content-type':'application/json'},
		body:JSON.stringify({confirmation}),
	});
}

beforeEach(()=>{
	vi.clearAllMocks();
	status=FundingStatus.PENDING_REVIEW;
	const record={
		id:'funding-1',userId:'user-1',type:FundingType.DEPOSIT,accountMode:'REAL',
		currency:'USD',amount:'125.00',status,
	};
	tx={
		fundingRequest:{
			findUnique:vi.fn(async()=>({...record,status})),
			updateMany:vi.fn(async()=>{
				if(status!==FundingStatus.PENDING&&status!==FundingStatus.PENDING_REVIEW)return {count:0};
				status=FundingStatus.CANCELLED;
				return {count:1};
			}),
			findUniqueOrThrow:vi.fn(async()=>({...record,status})),
		},
		auditLog:{create:vi.fn().mockResolvedValue({})},
	};
	mocks.requireAdmin.mockResolvedValue({id:'admin-1'});
	mocks.transaction.mockImplementation(async(callback:(transaction:unknown)=>Promise<unknown>)=>callback(tx));
	mocks.createNotification.mockResolvedValue(undefined);
});

describe('admin funding record cancellation',()=>{
	it('requires the authorized administrator before touching the record',async()=>{
		mocks.requireAdmin.mockRejectedValue(new Error('FORBIDDEN'));

		const response=await PATCH(request(),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(403);
		expect(mocks.transaction).not.toHaveBeenCalled();
	});

	it('cancels only the pending request and retains its financial history',async()=>{
		const response=await PATCH(request(),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({cancelled:true,recordRetained:true,status:FundingStatus.CANCELLED});
		expect(status).toBe(FundingStatus.CANCELLED);
		expect(tx.fundingRequest.updateMany).toHaveBeenCalledOnce();
		expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
			data:expect.objectContaining({action:'ADMIN_FUNDING_REQUEST_CANCELLED',entityId:'funding-1'}),
		}));
		expect(mocks.createNotification).toHaveBeenCalledOnce();
	});

	it('does not remove or alter completed funding history',async()=>{
		status=FundingStatus.COMPLETED;

		const response=await PATCH(request(),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(409);
		expect(status).toBe(FundingStatus.COMPLETED);
		expect(tx.fundingRequest.updateMany).not.toHaveBeenCalled();
		expect(tx.auditLog.create).not.toHaveBeenCalled();
	});

	it('requires the explicit cancellation confirmation',async()=>{
		const response=await PATCH(request('DELETE'),{params:Promise.resolve({id:'funding-1'})});

		expect(response.status).toBe(400);
		expect(tx.fundingRequest.updateMany).not.toHaveBeenCalled();
	});
});
