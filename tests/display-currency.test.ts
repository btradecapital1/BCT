import {describe,expect,it} from 'vitest';
import {currencyForCountry,formatDisplayUsd,isDisplayCurrency,normalizeCountryCode} from '@/lib/display-currency';

describe('display currency mapping and conversion',()=>{
	it.each([
		['NG','NGN'],
		['US','USD'],
		['GB','GBP'],
		['DE','EUR'],
		['CA','CAD'],
		['GH','GHS'],
		['ZA','ZAR'],
		['KE','KES'],
		['IN','INR'],
	] as const)('maps %s to %s', (country,currency)=>{
		expect(currencyForCountry(country)).toBe(currency);
	});

	it('uses USD when country detection is unavailable or invalid',()=>{
		expect(currencyForCountry(null)).toBe('USD');
		expect(currencyForCountry('XX')).toBe('USD');
		expect(normalizeCountryCode(' gb ')).toBe('GB');
		expect(normalizeCountryCode('not-a-country')).toBeNull();
	});

	it('converts only with a positive finite rate and retains USD when unavailable',()=>{
		expect(formatDisplayUsd('100','GBP',0.8,'en-GB')).toContain('80.00');
		expect(formatDisplayUsd('100','GBP',null,'en-GB')).toContain('100.00');
		expect(formatDisplayUsd('100','GBP',0,'en-GB')).toContain('100.00');
		expect(formatDisplayUsd('100','GBP',Number.NaN,'en-GB')).toContain('100.00');
		expect(formatDisplayUsd('100','GBP',-1,'en-GB')).toContain('100.00');
		expect(formatDisplayUsd('100','USD',0.8,'en-US')).toContain('100.00');
		expect(formatDisplayUsd('not-a-number','GBP',0.8)).toBe('—');
	});

	it('accepts only configured display currencies',()=>{
		expect(isDisplayCurrency('NGN')).toBe(true);
		expect(isDisplayCurrency('BTC')).toBe(false);
	});
});
