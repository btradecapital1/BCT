import {afterEach,describe,expect,it,vi} from 'vitest';
import {clearCountryCacheForTests,detectRequestCountry} from '@/lib/currency-location';

afterEach(()=>{
	clearCountryCacheForTests();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe('visitor country detection',()=>{
	it('prefers trusted edge country headers without external lookup',async()=>{
		vi.stubEnv('CF_PAGES','1');
		const fetch=vi.fn();
		vi.stubGlobal('fetch',fetch);
		await expect(detectRequestCountry(new Request('https://aurevia.example/',{headers:{'cf-ipcountry':'GB'}}))).resolves.toBe('GB');
		expect(fetch).not.toHaveBeenCalled();
	});

	it('ignores client-supplied country headers when the hosting platform is not verified',async()=>{
		vi.stubEnv('VERCEL','');
		vi.stubEnv('CF_PAGES','');
		const fetch=vi.fn().mockResolvedValue(new Response('FR\n',{status:200}));
		vi.stubGlobal('fetch',fetch);
		const request=new Request('https://aurevia.example/',{headers:{'cf-ipcountry':'GB','x-forwarded-for':'8.8.8.8'}});
		await expect(detectRequestCountry(request)).resolves.toBe('FR');
		expect(fetch).toHaveBeenCalledOnce();
	});

	it('looks up and caches a public proxy client IP',async()=>{
		const fetch=vi.fn().mockResolvedValue(new Response('NG\n',{status:200}));
		vi.stubGlobal('fetch',fetch);
		const request=new Request('https://aurevia.example/',{headers:{'x-forwarded-for':'203.0.113.1, 8.8.8.8'}});
		await expect(detectRequestCountry(request)).resolves.toBe('NG');
		await expect(detectRequestCountry(request)).resolves.toBe('NG');
		expect(fetch).toHaveBeenCalledOnce();
		expect(String(fetch.mock.calls[0][0])).toContain('8.8.8.8');
	});

	it('avoids geolocating private, reserved, or missing IP addresses',async()=>{
		const fetch=vi.fn();
		vi.stubGlobal('fetch',fetch);
		for(const ip of ['192.168.1.5','100.64.0.1','127.0.0.1','203.0.113.7']){
			await expect(detectRequestCountry(new Request('https://aurevia.example/',{headers:{'x-forwarded-for':ip}}))).resolves.toBeNull();
		}
		await expect(detectRequestCountry(new Request('https://aurevia.example/'))).resolves.toBeNull();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('falls back safely when the geolocation provider fails',async()=>{
		vi.spyOn(console,'warn').mockImplementation(()=>undefined);
		vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('network unavailable')));
		await expect(detectRequestCountry(new Request('https://aurevia.example/',{headers:{'x-forwarded-for':'8.8.4.4'}}))).resolves.toBeNull();
	});
});
