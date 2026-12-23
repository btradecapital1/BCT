import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	getMarket:vi.fn(),
	getQuote:vi.fn(),
}));

vi.mock('@/lib/market',()=>({getMarket:mocks.getMarket}));
vi.mock('@/lib/market-data-service',()=>({
	getMarketQuoteWithFallback:mocks.getQuote,
	getAdditionalMarketProviderKeys:vi.fn(()=>({twelveDataApiKey:'configured'})),
}));
vi.mock('@/lib/config/env',()=>({getServerConfiguration:()=>({marketData:{twelveDataApiKey:'configured'}})}));

import {GET} from '@/app/api/market/route';

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.getMarket.mockResolvedValue([{
		id:'instrument-1',symbol:'AAPL',price:100,name:'Apple Inc.',updatedAt:new Date('2026-01-01T00:00:00Z'),
	}]);
	mocks.getQuote.mockResolvedValue({
		price:200,previousClose:198,change:2,changePercent:1.01,updatedAt:'2026-12-01T12:00:00.000Z',
		source:'Twelve Data',isStale:false,
	});
});

describe('market catalogue route',()=>{
	it('uses external quotes for supported instruments',async()=>{
		const response=await GET();
		const [instrument]=await response.json();

		expect(instrument).toMatchObject({
			id:'instrument-1',symbol:'AAPL',price:200,changePercent:1.01,
			source:'Twelve Data',dataMode:'LIVE',marketStatus:'UNKNOWN',
			lastUpdatedAt:'2026-12-01T12:00:00.000Z',
		});
		expect(mocks.getQuote).toHaveBeenCalledWith(expect.objectContaining({id:'AAPL'}),expect.any(Object));
	});

	it('preserves enabled instruments outside the internal supported catalogue',async()=>{
		mocks.getMarket.mockResolvedValueOnce([{
			id:'custom-instrument',symbol:'CUSTOM',price:100,name:'Custom',updatedAt:new Date('2026-01-01T00:00:00Z'),
		}]);

		const response=await GET();

		expect(await response.json()).toMatchObject([{symbol:'CUSTOM',price:null,dataMode:'UNAVAILABLE'}]);
		expect(mocks.getQuote).not.toHaveBeenCalled();
	});
});
