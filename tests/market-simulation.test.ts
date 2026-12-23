import {describe,expect,it} from 'vitest';
import {getMarketDataProvider,tickMarkets} from '@/lib/market';

describe('market tick safety',()=>{
	it('does not generate simulated price or candle updates',async()=>{
		expect(getMarketDataProvider().dataMode).toBe('UNAVAILABLE');
		await expect(tickMarkets()).resolves.toEqual([]);
	});
});
