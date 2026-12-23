import {isIP} from 'node:net';
import {trustedProxyClientIp} from '@/lib/request-ip';
import {normalizeCountryCode} from '@/lib/display-currency';

type CachedCountry={country:string|null;expiresAt:number};
const countryCache=new Map<string,CachedCountry>();
const maxCacheEntries=2000;
const countryCacheTtlMs=24*60*60_000;

function isPublicIpv4(ip:string){
	if(isIP(ip)!==4)return false;
	const [first,second,third]=ip.split('.').map(Number);
	return first!==0&&first!==10&&first!==127
		&&!(first===100&&second>=64&&second<=127)
		&&!(first===172&&second>=16&&second<=31)
		&&!(first===169&&second===254)
		&&!(first===192&&(second===168||(second===0&&(third===0||third===2))||(second===88&&third===99)))
		&&!(first===198&&((second===18||second===19)||(second===51&&third===100)))
		&&!(first===203&&second===0&&third===113)
		&&first<224;
}

function countryFromHeaders(headers:Headers){
	if(process.env.VERCEL==='1')return normalizeCountryCode(headers.get('x-vercel-ip-country'));
	if(process.env.CF_PAGES==='1')return normalizeCountryCode(headers.get('cf-ipcountry'));
	return null;
}

export async function detectRequestCountry(request:Request):Promise<string|null>{
	const edgeCountry=countryFromHeaders(request.headers);
	if(edgeCountry)return edgeCountry;
	const ip=trustedProxyClientIp(request);
	if(!ip||!isPublicIpv4(ip))return null;
	const cached=countryCache.get(ip);
	if(cached&&cached.expiresAt>Date.now())return cached.country;
	try{
		const response=await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/country/`,{
			headers:{accept:'text/plain'},
			signal:AbortSignal.timeout(1800),
			cache:'no-store',
		});
		if(!response.ok)throw new Error(`IP geolocation returned ${response.status}`);
		const country=normalizeCountryCode(await response.text());
		if(countryCache.size>=maxCacheEntries){
			const oldest=countryCache.keys().next().value;
			if(oldest)countryCache.delete(oldest);
		}
		countryCache.set(ip,{country,expiresAt:Date.now()+countryCacheTtlMs});
		return country;
	}catch(error){
		console.warn('IP country lookup unavailable; using the default display currency.',{
			errorName:error instanceof Error?error.name:'UnknownError',
		});
		return null;
	}
}

export function clearCountryCacheForTests(){
	countryCache.clear();
}
