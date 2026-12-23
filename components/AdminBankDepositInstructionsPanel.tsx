'use client';

import {useEffect,useState} from 'react';

type Instructions={id:string;enabled:boolean;bankName:string;accountName:string;accountNumber:string;paymentEmail:string;currency:'USD';instructions:string};

const empty:Instructions={id:'',enabled:false,bankName:'',accountName:'',accountNumber:'',paymentEmail:'',currency:'USD',instructions:''};

export default function AdminBankDepositInstructionsPanel(){
	const [form,setForm]=useState<Instructions>(empty);
	const [loading,setLoading]=useState(true);
	const [saving,setSaving]=useState(false);
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');

	useEffect(()=>{
		let active=true;
		void fetch('/api/admin/deposit-instructions',{cache:'no-store'}).then(async response=>{
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to load receiving instructions.');
			if(active&&result.instructions)setForm({...result.instructions,paymentEmail:result.instructions.paymentEmail||''});
		}).catch(exception=>{if(active)setError(exception instanceof Error?exception.message:'Unable to load receiving instructions.')})
			.finally(()=>{if(active)setLoading(false)});
		return()=>{active=false};
	},[]);

	async function save(event:React.FormEvent<HTMLFormElement>){
		event.preventDefault();
		setSaving(true);setError('');setMessage('');
		try{
			const response=await fetch('/api/admin/deposit-instructions',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({
				...(form.id?{id:form.id}:{}),enabled:form.enabled,bankName:form.bankName,accountName:form.accountName,accountNumber:form.accountNumber,
				...(form.paymentEmail?{paymentEmail:form.paymentEmail}:{}),currency:form.currency,instructions:form.instructions,
			})});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to save receiving instructions.');
			setForm({...result.instructions,paymentEmail:result.instructions.paymentEmail||''});
			setMessage(result.instructions.enabled?'Bank deposit instructions saved and enabled.':'Bank deposit instructions saved but remain disabled.');
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to save receiving instructions.')}
		finally{setSaving(false)}
	}

	return <section className="account-panel card mb-4 p-5" aria-labelledby="bank-deposit-config-heading">
		<div className="account-panel-title"><div><span className="account-kicker">RECEIVING CONFIGURATION</span><h2 id="bank-deposit-config-heading">Bank deposit instructions</h2><p className="account-panel-subtitle">Only this administrator-managed destination is shown to users. No account details are seeded or hardcoded.</p></div></div>
		{error&&<p className="mb-3 text-sm text-loss" role="alert">{error}</p>}
		{message&&<p className="mb-3 text-sm text-profit" role="status">{message}</p>}
		{loading?<p className="account-empty" role="status">Loading receiving instructions…</p>:<form className="grid gap-3 sm:grid-cols-2" onSubmit={event=>void save(event)}>
			<label className="account-label">Receiving bank name<input className="input mt-1 min-h-11" value={form.bankName} onChange={event=>setForm(current=>({...current,bankName:event.target.value}))} minLength={2} maxLength={120} required/></label>
			<label className="account-label">Account name<input className="input mt-1 min-h-11" value={form.accountName} onChange={event=>setForm(current=>({...current,accountName:event.target.value}))} minLength={2} maxLength={120} required/></label>
			<label className="account-label">Account number<input className="input mt-1 min-h-11" value={form.accountNumber} onChange={event=>setForm(current=>({...current,accountNumber:event.target.value}))} minLength={4} maxLength={64} required/></label>
			<label className="account-label">Payment email (optional)<input className="input mt-1 min-h-11" type="email" value={form.paymentEmail} onChange={event=>setForm(current=>({...current,paymentEmail:event.target.value}))} maxLength={254}/></label>
			<label className="account-label">Payment currency<input className="input mt-1 min-h-11" value="USD" readOnly aria-readonly="true"/><small className="text-xs muted">Real wallet deposits currently settle only in USD.</small></label>
			<label className="account-label sm:col-span-2">Deposit instructions<textarea className="input mt-1 min-h-20" value={form.instructions} onChange={event=>setForm(current=>({...current,instructions:event.target.value}))} minLength={3} maxLength={1000} required/></label>
			<label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={form.enabled} onChange={event=>setForm(current=>({...current,enabled:event.target.checked}))}/>Enable bank deposits using this destination</label>
			<div className="sm:col-span-2"><button className="btn min-h-11 bg-gold text-black" type="submit" disabled={saving}>{saving?'Saving…':'Save receiving instructions'}</button></div>
		</form>}
	</section>;
}
