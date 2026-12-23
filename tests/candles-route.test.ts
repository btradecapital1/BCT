import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	instrumentFindUnique:vi.fn(),
	getConfiguration:vi.fn(),
	getProviders:vi.fn(),
	getHistory:vi.fn(),
}));

vi.mock('@/lib/db',()=>({db:{
	instrument:{findUnique:mocks.instrumentFindUnique},
}}));
vi.mock('@/lib/config/env',()=>({getServerConfiguration:mocks.getConfiguration}));
vi.mock('@/lib/market-data-service',()=>({
	getAdditionalMarketProviderKeys:mocks.getProviders,
	getMarketHistoryWithFallback:mocks.getHistory,
}));

import {GET} from '@/app/api/candles/route';
import {MarketDataError} from '@/lib/live-market';

const request=(range='1d',instrumentId='instrument-1')=>new Request(
	`https://aurevia.test/api/candles?instrumentId=${encodeURIComponent(instrumentId)}&range=${range}`,
);

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.instrumentFindUnique.mockResolvedValue({symbol:'AAPL'});
	mocks.getConfiguration.mockReturnValue({marketData:{}});
	mocks.getProviders.mockReturnValue({twelveDataApiKey:'server-key'});
	mocks.getHistory.mockResolvedValue({
		candles:[{time:1_800_000_000,open:199,high:201,low:198,close:200,volume:10}],
		source:'Twelve Data',
	});
});

describe('authoritative candles route',()=>{
	it('returns provider OHLCV history in the legacy response shape',async()=>{
		const response=await GET(request('5d'));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual([{
			ts:new Date(1_800_000_000_000).toISOString(),
			open:199,high:201,low:198,close:200,volume:10,
		}]);
		expect(mocks.getHistory).toHaveBeenCalledWith(
			expect.objectContaining({id:'AAPL'}),'5m',expect.objectContaining({twelveDataApiKey:'server-key'}),
		);
	});

	it('does not fall back to generated candles when Twelve Data is unavailable',async()=>{
		mocks.getHistory.mockRejectedValue(new MarketDataError('Twelve Data candles are unavailable.',503));

		const response=await GET(request());

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			error:'Twelve Data candles are unavailable.',
			source:'Unavailable',
		});
		expect(response.headers.get('Cache-Control')).toBe('private, no-store');
	});

	it('rejects invalid ranges and instruments without an authoritative market symbol',async()=>{
		expect((await GET(request('invalid'))).status).toBe(400);
		mocks.instrumentFindUnique.mockResolvedValue({symbol:'UNSUPPORTED'});
		expect((await GET(request())).status).toBe(404);
		expect(mocks.getHistory).not.toHaveBeenCalled();
	});
});
