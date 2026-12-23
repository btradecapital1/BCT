import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	findUnique:vi.fn(),
	upsert:vi.fn(),
	rateLimit:vi.fn(),
	getConfiguration:vi.fn(),
	getProviders:vi.fn(),
	getQuote:vi.fn(),
}));

vi.mock('@/lib/db',()=>({db:{exchangeRate:{findUnique:mocks.findUnique,upsert:mocks.upsert}}}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:mocks.rateLimit}));
vi.mock('@/lib/config/env',()=>({getServerConfiguration:mocks.getConfiguration}));
vi.mock('@/lib/market-data-service',()=>({
	getAdditionalMarketProviderKeys:mocks.getProviders,
	getMarketQuoteWithFallback:mocks.getQuote,
}));

import {GET} from '@/app/api/currency-rates/route';

const request=(to='EUR')=>new Request(`http://localhost/api/currency-rates?to=${to}`,{headers:{'x-forwarded-for':'8.8.8.8'}});

beforeEach(()=>{
	mocks.findUnique.mockReset().mockResolvedValue(null);
	mocks.upsert.mockReset().mockImplementation(({create})=>Promise.resolve({...create}));
	mocks.rateLimit.mockReset();
	mocks.getConfiguration.mockReset().mockReturnValue({marketData:{}});
	mocks.getProviders.mockReset().mockReturnValue({});
	mocks.getQuote.mockReset().mockRejectedValue(new Error('PROVIDER_UNAVAILABLE'));
	vi.spyOn(console,'warn').mockImplementation(()=>undefined);
});
afterEach(()=>{
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('currency rate provider handling',()=>{
	it('uses and caches a validated Frankfurter rate before secondary providers',async()=>{
		const observedDate=new Date(Date.now()-12*60*60_000).toISOString().slice(0,10);
		const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify([
			{base:'USD',quote:'EUR',rate:0.93,date:observedDate},
		]),{status:200,headers:{'content-type':'application/json'}}));
		vi.stubGlobal('fetch',fetch);

		const response=await GET(request());

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({baseCurrency:'USD',quoteCurrency:'EUR',rate:0.93,source:'Frankfurter',status:'CURRENT'});
		expect(String(fetch.mock.calls[0][0])).toContain('api.frankfurter.dev/v2/rates?base=USD&quotes=EUR');
		expect(mocks.upsert).toHaveBeenCalledOnce();
		expect(mocks.getQuote).not.toHaveBeenCalled();
	});

	it('uses ExchangeRate-API when the primary rate provider fails',async()=>{
		const fetch=vi.fn()
			.mockRejectedValueOnce(new Error('primary unavailable'))
			.mockResolvedValueOnce(new Response(JSON.stringify({
				result:'success',base_code:'USD',rates:{GBP:0.8},time_last_update_unix:Math.floor(Date.now()/1000),
			}),{status:200,headers:{'content-type':'application/json'}}));
		vi.stubGlobal('fetch',fetch);

		const response=await GET(request('GBP'));

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({quoteCurrency:'GBP',rate:0.8,source:'ExchangeRate-API'});
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('uses a fresh market quote after both FX providers fail',async()=>{
		const fetch=vi.fn().mockRejectedValue(new Error('provider unavailable'));
		vi.stubGlobal('fetch',fetch);
		mocks.getQuote.mockResolvedValue({
			price:1600,source:'Twelve Data',isStale:false,updatedAt:new Date().toISOString(),
		});

		const response=await GET(request('NGN'));

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({quoteCurrency:'NGN',rate:1600,source:'Twelve Data'});
		expect(mocks.getQuote).toHaveBeenCalledOnce();
	});

	it('labels and returns the last known stale rate only within the seven-day limit',async()=>{
		mocks.findUnique.mockResolvedValue({
			rate:'0.91',source:'Frankfurter',observedAt:new Date(Date.now()-48*60*60_000),
		});
		vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('provider unavailable')));

		const response=await GET(request());

		expect(await response.json()).toMatchObject({rate:'0.91',source:'Frankfurter',status:'STALE'});
	});

	it('returns unavailable instead of inventing a rate when every source fails',async()=>{
		mocks.findUnique.mockResolvedValue(null);
		vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('provider unavailable')));

		const response=await GET(request());

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({error:'A verified exchange rate is currently unavailable.'});
		expect(mocks.upsert).not.toHaveBeenCalled();
	});

	it('rejects unsupported currency codes without requesting a provider',async()=>{
		const fetch=vi.fn();
		vi.stubGlobal('fetch',fetch);

		const response=await GET(request('BTC'));

		expect(response.status).toBe(400);
		expect(fetch).not.toHaveBeenCalled();
	});
});
