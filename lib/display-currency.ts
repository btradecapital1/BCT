export const DISPLAY_CURRENCIES=['USD','EUR','GBP','NGN','CAD','AUD','CHF','JPY','GHS','ZAR','KES','INR'] as const;
export type DisplayCurrency=(typeof DISPLAY_CURRENCIES)[number];
export type DisplayCurrencyMode='AUTO'|'MANUAL';

const currenciesByCountry:Record<string,DisplayCurrency>={
	US:'USD',GB:'GBP',IE:'EUR',DE:'EUR',FR:'EUR',IT:'EUR',ES:'EUR',PT:'EUR',NL:'EUR',BE:'EUR',LU:'EUR',
	AT:'EUR',FI:'EUR',GR:'EUR',CY:'EUR',MT:'EUR',SK:'EUR',SI:'EUR',EE:'EUR',LV:'EUR',LT:'EUR',HR:'EUR',
	AD:'EUR',MC:'EUR',SM:'EUR',VA:'EUR',ME:'EUR',XK:'EUR',BG:'EUR',
	NG:'NGN',CA:'CAD',GH:'GHS',ZA:'ZAR',KE:'KES',IN:'INR',AU:'AUD',CH:'CHF',JP:'JPY',
};

export function normalizeCountryCode(value:string|null|undefined){
	const country=value?.trim().toUpperCase();
	return country&&/^[A-Z]{2}$/.test(country)&&country!=='XX'?country:null;
}

export function currencyForCountry(country:string|null|undefined):DisplayCurrency{
	const code=normalizeCountryCode(country);
	return code?currenciesByCountry[code]??'USD':'USD';
}

export function isDisplayCurrency(value:unknown):value is DisplayCurrency{
	return typeof value==='string'&&(DISPLAY_CURRENCIES as readonly string[]).includes(value);
}

export function isDisplayCurrencyMode(value:unknown):value is DisplayCurrencyMode{
	return value==='AUTO'||value==='MANUAL';
}

export function displayLocaleForCountry(country:string|null|undefined,fallback='en-US'){
	const code=normalizeCountryCode(country);
	if(!code)return fallback;
	switch(code){
		case 'GB':return 'en-GB';
		case 'US':return 'en-US';
		case 'CA':return 'en-CA';
		case 'NG':return 'en-NG';
		case 'GH':return 'en-GH';
		case 'ZA':return 'en-ZA';
		case 'KE':return 'en-KE';
		case 'IN':return 'en-IN';
		case 'AU':return 'en-AU';
		case 'CH':return 'de-CH';
		case 'JP':return 'ja-JP';
		case 'DE':case 'AT':return 'de-DE';
		case 'FR':return 'fr-FR';
		case 'ES':return 'es-ES';
		case 'IT':return 'it-IT';
		default:return 'en-IE';
	}
}

export function formatDisplayUsd(value:number|string,currency:DisplayCurrency,rate:number|null,locale='en-US'){
	const amount=Number(value);
	if(!Number.isFinite(amount))return '—';
	const conversionRate=rate!==null&&Number.isFinite(rate)&&rate>0?rate:null;
	const appliedCurrency=currency==='USD'||conversionRate===null?'USD':currency;
	const converted=currency==='USD'||conversionRate===null?amount:amount*conversionRate;
	const formatted=new Intl.NumberFormat(displayLocaleForCountry(undefined,locale),{
		style:'currency',currency:appliedCurrency,minimumFractionDigits:2,maximumFractionDigits:2,
	}).format(converted);
	return appliedCurrency==='CAD'||appliedCurrency==='AUD'?`${formatted} ${appliedCurrency}`:formatted;
}
