import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	findUniqueOrThrow:vi.fn(),
	update:vi.fn(),
	createAudit:vi.fn(),
	detectCountry:vi.fn(),
	transaction:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({
	requireUser:mocks.requireUser,
	authFailureStatus:(error:unknown)=>{
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return 401;
		if(error instanceof Error&&error.message==='FORBIDDEN')return 403;
		return null;
	},
}));
vi.mock('@/lib/currency-location',()=>({detectRequestCountry:mocks.detectCountry}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUniqueOrThrow:mocks.findUniqueOrThrow,update:mocks.update},
	auditLog:{create:mocks.createAudit},
	$transaction:mocks.transaction,
}}));

import {GET,PATCH} from '@/app/api/currency-preference/route';

beforeEach(()=>{
	mocks.requireUser.mockReset().mockResolvedValue({id:'user-1'});
	mocks.findUniqueOrThrow.mockReset().mockResolvedValue({preferredDisplayCurrency:'USD',displayCurrencyMode:'AUTO'});
	mocks.update.mockReset().mockResolvedValue({});
	mocks.createAudit.mockReset().mockResolvedValue({});
	mocks.detectCountry.mockReset().mockResolvedValue('GB');
	mocks.transaction.mockReset().mockImplementation(async callback=>callback({
		user:{findUniqueOrThrow:mocks.findUniqueOrThrow,update:mocks.update},
		auditLog:{create:mocks.createAudit},
	}));
});
afterEach(()=>vi.restoreAllMocks());

describe('display currency preference',()=>{
	it('returns automatic country currency for authenticated users',async()=>{
		const response=await GET(new Request('https://aurevia.example/api/currency-preference'));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({currency:'GBP',mode:'AUTO',country:'GB'});
	});

	it('preserves authenticated manual preferences',async()=>{
		mocks.findUniqueOrThrow.mockResolvedValue({preferredDisplayCurrency:'CAD',displayCurrencyMode:'MANUAL'});
		const response=await GET(new Request('https://aurevia.example/api/currency-preference'));
		expect(await response.json()).toMatchObject({currency:'CAD',mode:'MANUAL'});
	});

	it('persists authenticated preference changes without touching ledger data',async()=>{
		const response=await PATCH(new Request('https://aurevia.example/api/currency-preference',{
			method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'MANUAL',currency:'NGN'}),
		}));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({currency:'NGN',mode:'MANUAL'});
		expect(response.headers.get('set-cookie')).toBeNull();
		expect(mocks.update).toHaveBeenCalledWith({where:{id:'user-1'},data:{preferredDisplayCurrency:'NGN',displayCurrencyMode:'MANUAL'}});
		expect(mocks.createAudit).toHaveBeenCalledWith(expect.objectContaining({
			data:expect.objectContaining({metadata:expect.objectContaining({ledgerChanged:false})}),
		}));
	});

	it('persists guest manual choices in response cookies without database writes',async()=>{
		mocks.requireUser.mockRejectedValue(new Error('UNAUTHORIZED'));
		const response=await PATCH(new Request('https://aurevia.example/api/currency-preference',{
			method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'MANUAL',currency:'EUR'}),
		}));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({currency:'EUR',mode:'MANUAL'});
		expect(response.headers.get('set-cookie')).toContain('aurevia-display-currency-mode=MANUAL');
		expect(mocks.transaction).not.toHaveBeenCalled();
	});

	it('maps country detection failure to USD and supports restoring AUTO',async()=>{
		mocks.requireUser.mockRejectedValue(new Error('UNAUTHORIZED'));
		mocks.detectCountry.mockResolvedValue(null);
		const response=await PATCH(new Request('https://aurevia.example/api/currency-preference',{
			method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'AUTO'}),
		}));
		expect(await response.json()).toMatchObject({currency:'USD',mode:'AUTO',country:null});
	});

	it('rejects unsupported manual currencies and forbidden users',async()=>{
		const invalid=await PATCH(new Request('https://aurevia.example/api/currency-preference',{
			method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'MANUAL',currency:'BTC'}),
		}));
		expect(invalid.status).toBe(400);

		mocks.requireUser.mockRejectedValueOnce(new Error('FORBIDDEN'));
		const forbidden=await PATCH(new Request('https://aurevia.example/api/currency-preference',{
			method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({currency:'EUR'}),
		}));
		expect(forbidden.status).toBe(403);
	});
});
