import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	freeQuote:vi.fn(),
	freeQuotes:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/free-market-quotes',()=>({
	getFreeMarketQuote:mocks.freeQuote,
	getFreeMarketQuotes:mocks.freeQuotes,
}));

import {GET} from '@/app/api/market/free-quote/route';

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireUser.mockResolvedValue({id:'user-1'});
	mocks.freeQuote.mockResolvedValue(null);
	mocks.freeQuotes.mockResolvedValue(new Map());
});

describe('free market quote route',()=>{
	it('reports unavailable when public quote providers have no data',async()=>{
		const response=await GET(new Request('https://aurevia.test/api/market/free-quote?symbol=AAPL'));
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({error:'No free quote available for this symbol.'});
	});

	it('returns only provider quotes in bulk and leaves missing symbols unavailable',async()=>{
		mocks.freeQuotes.mockResolvedValue(new Map([['BTC',{symbol:'BTC',price:90,updatedAt:new Date().toISOString(),source:'Binance',isStale:false}]]));

		const response=await GET(new Request('https://aurevia.test/api/market/free-quote?symbols=BTC,AAPL'));
		const result=await response.json();

		expect(result.quotes.BTC).toMatchObject({price:90,source:'Binance'});
		expect(result.quotes).not.toHaveProperty('AAPL');
	});
});
