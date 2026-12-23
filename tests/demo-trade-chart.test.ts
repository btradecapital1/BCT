import {describe,expect,it} from 'vitest';
import {normalizeDemoTradeCandles} from '@/lib/demo-trade-chart';

describe('DEMO trade chart candles',()=>{
	it('normalizes stored simulated candles and preserves their OHLCV values',()=>{
		expect(normalizeDemoTradeCandles([{
			ts:'2026-11-18T19:00:00.000Z',
			open:'99.5',
			high:'101',
			low:'98',
			close:'100.5',
			volume:'12.25',
		}])).toEqual([{
			time:Date.parse('2026-11-18T19:00:00Z')/1000,
			open:99.5,
			high:101,
			low:98,
			close:100.5,
			volume:12.25,
		}]);
	});

	it('does not fabricate a current-mark candle before simulated history exists',()=>{
		expect(normalizeDemoTradeCandles([],'1m')).toEqual([]);
	});

	it('aggregates stored candles into the selected chart interval',()=>{
		const candles=normalizeDemoTradeCandles([
			{ts:'2026-11-18T19:00:00Z',open:'99',high:'101',low:'98',close:'100',volume:'2'},
			{ts:'2026-11-18T19:01:00Z',open:'100',high:'103',low:'99',close:'102',volume:'3'},
		],'5m');
		expect(candles).toEqual([{
			time:Math.floor(Date.parse('2026-11-18T19:00:00Z')/300_000)*300,
			open:99,
			high:103,
			low:98,
			close:102,
			volume:5,
		}]);
	});

	it('drops invalid stored bars instead of charting malformed prices',()=>{
		expect(normalizeDemoTradeCandles([{
			ts:'2026-11-18T19:00:00.000Z',
			open:'100',
			high:'99',
			low:'98',
			close:'101',
			volume:'1',
		}],'1m')).toEqual([]);
	});
});
