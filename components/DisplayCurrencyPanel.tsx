'use client';

import {useState} from 'react';
import {DISPLAY_CURRENCIES} from '@/lib/display-currency';
import {useDisplayCurrency} from '@/lib/display-currency-context';

type Props={values:Array<{label:string;amount:string|null}>};
const money=(amount:number,currency:string)=>new Intl.NumberFormat(undefined,{style:'currency',currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(amount);

export default function DisplayCurrencyPanel({values}:Props){
	const {currency,rate,rateError,loading,setManualCurrency}=useDisplayCurrency();
	const [saving,setSaving]=useState(false);
	const [error,setError]=useState('');
	async function changeCurrency(value:string){
		setSaving(true);setError('');
		try{await setManualCurrency(value as typeof currency)}
		catch(exception){setError(exception instanceof Error?exception.message:'Unable to save currency preference.')}
		finally{setSaving(false)}
	}

	return <section className="account-panel card p-4" aria-label="Display currency">
		<div className="grid gap-3 sm:grid-cols-[auto_1fr] sm:items-start">
			<label className="display-currency-control">Preferred display currency<select aria-label="Preferred display currency" className="input" value={currency} disabled={loading||saving} onChange={event=>void changeCurrency(event.target.value)}>{DISPLAY_CURRENCIES.map(code=><option key={code}>{code}</option>)}</select></label>
			<div className="text-sm" aria-live="polite">
				{currency==='USD'
					?<p>USD ledger values.</p>
					:rate
						?<><p>Approximate · 1 USD = {rate.rate.toLocaleString(undefined,{maximumSignificantDigits:8})} {currency}{rate.status==='STALE'?' · rate may be outdated':''} · observed {new Date(rate.observedAt).toLocaleString()}</p><div className="grid gap-1 sm:grid-cols-2">{values.map(({label,amount})=><p key={label}><span className="muted">{label}: </span>{amount===null?'Unavailable':money(Number(amount)*rate.rate,currency)}</p>)}</div></>
						:!rateError?<p className="text-xs text-amber-200">Loading {currency} rate…</p>:null}
				{(error||rateError)&&currency!=='USD'&&<p className="mt-1 text-xs text-loss" role="alert">{error||'Exchange rate unavailable; values remain in USD.'}</p>}
			</div>
		</div>
	</section>;
}
