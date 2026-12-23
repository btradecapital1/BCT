'use client';

import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {CheckCircle2,Search,ShieldCheck,UserRound,WalletCards} from 'lucide-react';

type Wallet={currency:string;balance:string|number;availableBalance:string|number};
type EligibleUser={id:string;accountIdentifier:string;name:string;email:string;accountMode:'DEMO'|'REAL';wallets:Wallet[]};
type DepositHistoryRow={
	id:string;
	reference:string;
	user:{id:string;name:string;email:string|null;accountIdentifier:string};
	amount:string|number;
	currency:string;
	previousBalance:string|number|null;
	newBalance:string|number|null;
	admin:{id:string;name:string|null;email:string}|null;
	reason:string|null;
	internalReference:string|null;
	status:string;
	createdAt:string;
};
type DepositResult={
	replayed:boolean;
	operation:{reference:string;createdAt:string;amount:string|number;currency:string;accountMode:'DEMO'|'REAL'};
	user:{id:string;name:string|null;email:string};
	previousBalance:string;
	newBalance:string;
	previousAvailableBalance:string;
	newAvailableBalance:string;
};

const currencies=['USD','EUR','GBP','NGN','CAD','AUD','CHF','JPY'];
const money=(value:string|number|undefined,currency:string)=>{
	const numeric=Number(value||0);
	return `${Number.isFinite(numeric)?numeric.toLocaleString(undefined,{minimumFractionDigits:currency==='JPY'?0:2,maximumFractionDigits:currency==='JPY'?0:2}):String(value)} ${currency}`;
};

export default function AdminDirectDepositPanel(){
	const [search,setSearch]=useState('');
	const [users,setUsers]=useState<EligibleUser[]>([]);
	const [selected,setSelected]=useState<EligibleUser|null>(null);
	const [currency,setCurrency]=useState('USD');
	const [amount,setAmount]=useState('');
	const [reason,setReason]=useState('');
	const [internalReference,setInternalReference]=useState('');
	const [reviewed,setReviewed]=useState(false);
	const [history,setHistory]=useState<DepositHistoryRow[]>([]);
	const [historyUser,setHistoryUser]=useState('');
	const [historyReference,setHistoryReference]=useState('');
	const [historyCurrency,setHistoryCurrency]=useState('');
	const [from,setFrom]=useState('');
	const [to,setTo]=useState('');
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');
	const [busy,setBusy]=useState(false);
	const [loadingUsers,setLoadingUsers]=useState(false);
	const [result,setResult]=useState<DepositResult|null>(null);
	const idempotencyRef=useRef<{fingerprint:string;key:string}|null>(null);
	const selectedWallet=selected?.wallets.find(wallet=>wallet.currency===currency)||null;
	const amountNumber=Number(amount);
	const expectedBalance=useMemo(()=>{
		if(!selectedWallet||!Number.isFinite(amountNumber)||amountNumber<=0)return null;
		return Number(selectedWallet.availableBalance)+amountNumber;
	},[amountNumber,selectedWallet]);

	const loadHistory=useCallback(async()=>{
		try{
			const params=new URLSearchParams({history:'true'});
			if(historyUser.trim())params.set('user',historyUser.trim());
			if(historyReference.trim())params.set('reference',historyReference.trim());
			if(historyCurrency)params.set('currency',historyCurrency);
			if(from)params.set('from',from);
			if(to)params.set('to',to);
			const response=await fetch(`/api/admin/direct-deposits?${params}`,{cache:'no-store'});
			const data=await response.json();
			if(!response.ok)throw new Error(data.error||'Unable to load direct deposit history.');
			setHistory(Array.isArray(data.transactions)?data.transactions:[]);
		}catch(exception){
			setError(exception instanceof Error?exception.message:'Direct deposit history is unavailable.');
		}
	},[from,historyCurrency,historyReference,historyUser,to]);

	useEffect(()=>{
		const query=search.trim();
		if(query.length<2){setUsers([]);return}
		let active=true;
		setLoadingUsers(true);
		const timer=window.setTimeout(async()=>{
			try{
				const response=await fetch(`/api/admin/direct-deposits?search=${encodeURIComponent(query)}`,{cache:'no-store'});
				const data=await response.json();
				if(!response.ok)throw new Error(data.error||'Unable to search eligible users.');
				if(active)setUsers(Array.isArray(data.users)?data.users:[]);
			}catch(exception){
				if(active)setError(exception instanceof Error?exception.message:'User search is unavailable.');
			}finally{
				if(active)setLoadingUsers(false);
			}
		},250);
		return ()=>{active=false;window.clearTimeout(timer)};
	},[search]);

	useEffect(()=>{
		const timer=window.setTimeout(()=>void loadHistory(),150);
		return ()=>window.clearTimeout(timer);
	},[loadHistory]);

	function selectUser(user:EligibleUser){
		setSelected(user);
		setCurrency(user.wallets[0]?.currency||'USD');
		setReviewed(false);
		setResult(null);
		idempotencyRef.current=null;
	}

	async function submitDeposit(event:React.FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!selected||!selectedWallet||!reviewed||busy)return;
		setBusy(true);setError('');setMessage('');setResult(null);
		const payload={
			userId:selected.id,
			amount:amount.trim(),
			currency,
			reason:reason.trim(),
			internalReference:internalReference.trim(),
		};
		const fingerprint=JSON.stringify(payload);
		if(idempotencyRef.current?.fingerprint!==fingerprint){
			idempotencyRef.current={fingerprint,key:crypto.randomUUID()};
		}
		try{
			const response=await fetch('/api/admin/direct-deposits',{
				method:'POST',
				headers:{'content-type':'application/json','Idempotency-Key':idempotencyRef.current.key},
				body:JSON.stringify({...payload,idempotencyKey:idempotencyRef.current.key}),
			});
			const data=await response.json();
			if(!response.ok)throw new Error(data.error||'Unable to credit the selected wallet.');
			const committed=data as DepositResult;
			setResult(committed);
			setMessage(`${committed.replayed?'Previously committed':'Committed'} ${money(committed.operation.amount,committed.operation.currency)} to ${committed.user.name||committed.user.email}.`);
			setAmount('');
			setReviewed(false);
			idempotencyRef.current=null;
			await Promise.all([loadHistory(),refreshSelectedUser(selected.id)]);
		}catch(exception){
			setError(exception instanceof Error?exception.message:'Unable to submit the direct deposit.');
		}finally{
			setBusy(false);
		}
	}

	async function refreshSelectedUser(userId:string){
		try{
			const response=await fetch(`/api/admin/direct-deposits?search=${encodeURIComponent(userId)}`,{cache:'no-store'});
			const data=await response.json();
			if(!response.ok)throw new Error(data.error||'Unable to refresh the selected wallet.');
			const fresh=(data.users as EligibleUser[]|undefined)?.find(user=>user.id===userId);
			if(fresh){setSelected(fresh);setCurrency(current=>fresh.wallets.some(wallet=>wallet.currency===current)?current:fresh.wallets[0]?.currency||'USD')}
		}catch(exception){
			setError(exception instanceof Error?exception.message:'Wallet balance refresh failed.');
		}
	}

	return <main className="account-page admin-direct-deposit">
		<header className="account-heading"><div><span className="account-kicker">ADMIN · WALLET MANAGEMENT</span><h1>Direct User Deposit</h1><p>Credit an eligible BtradeCapital wallet immediately through the centralized ledger. This does not create or alter a user deposit request.</p></div></header>
		{error&&<div className="account-callout mb-3" role="alert">{error}</div>}
		{message&&<div className="account-callout mb-3" role="status"><CheckCircle2 size={16}/>{message}</div>}
		{result&&<div className="account-callout mb-3" role="status">Transaction reference: <strong>{result.operation.reference}</strong> · New available balance: <strong>{money(result.newAvailableBalance,result.operation.currency)}</strong></div>}

		<section className="account-panel card p-5">
			<div className="account-panel-title"><div><span className="account-kicker">IMMEDIATE LEDGER CREDIT</span><h2><WalletCards size={17} className="gold"/> Select an eligible user</h2></div></div>
			<label className="grid max-w-2xl gap-1 text-sm">Search by full name, email, or user ID
				<span className="relative"><Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 opacity-60"/><input className="form-input pl-10" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Enter at least two characters" autoComplete="off"/></span>
			</label>
			{search.trim().length>=2&&<div className="mt-3 max-h-64 max-w-2xl overflow-auto rounded-lg border border-white/10">
				{loadingUsers?<p className="p-3 text-sm opacity-70">Searching eligible accounts…</p>:users.length?users.map(user=><button type="button" key={user.id} className={`flex w-full items-center justify-between gap-3 border-b border-white/5 p-3 text-left last:border-0 hover:bg-white/5 ${selected?.id===user.id?'bg-white/5':''}`} onClick={()=>selectUser(user)}>
					<span className="min-w-0"><b className="block truncate">{user.name}</b><small className="block truncate opacity-70">{user.email} · {user.id}</small></span><span className="shrink-0 text-xs opacity-70">{user.accountMode}</span>
				</button>):<p className="p-3 text-sm opacity-70">No eligible users found.</p>}
			</div>}
			{selected&&<form className="mt-5 grid gap-4" onSubmit={submitDeposit}>
				<div className="rounded-lg border border-white/10 bg-white/[0.025] p-4">
					<div className="mb-3 flex items-center gap-2"><UserRound size={17} className="gold"/><h3 className="font-semibold">Selected account</h3></div>
					<div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
						<div><small className="block opacity-60">Identity</small><b>{selected.name}</b></div>
						<div><small className="block opacity-60">Email</small><b className="break-all">{selected.email}</b></div>
						<div><small className="block opacity-60">User ID</small><b className="break-all">{selected.id}</b></div>
						<div><small className="block opacity-60">Account identifier</small><b>{selected.accountIdentifier}</b></div>
					</div>
				</div>
				<div className="grid gap-3 sm:grid-cols-2">
					<label className="grid gap-1 text-sm">Wallet currency<select className="form-input" value={currency} onChange={event=>{setCurrency(event.target.value);setReviewed(false)}}>{selected.wallets.map(wallet=><option key={wallet.currency} value={wallet.currency}>{wallet.currency}</option>)}</select></label>
					<div className="rounded-lg border border-white/10 p-3"><small className="block opacity-60">Current available wallet balance</small><b>{money(selectedWallet?.availableBalance,currency)}</b></div>
					<label className="grid gap-1 text-sm">Deposit amount
						<input className="form-input" type="number" inputMode="decimal" min={currency==='JPY'?'1':'0.01'} max="1000000" step={currency==='JPY'?'1':'0.01'} value={amount} onChange={event=>{setAmount(event.target.value);setReviewed(false)}} required/>
					</label>
					<label className="grid gap-1 text-sm">Transaction description (optional)<input className="form-input" value={reason} onChange={event=>setReason(event.target.value)} maxLength={300} placeholder="Why is this wallet being credited?"/></label>
					<label className="grid gap-1 text-sm sm:col-span-2">Internal administrator reference (optional)<input className="form-input" value={internalReference} onChange={event=>setInternalReference(event.target.value)} maxLength={120} placeholder="Internal reconciliation or case reference"/></label>
				</div>
				<div className="rounded-lg border border-emerald-500/20 bg-emerald-950/20 p-4">
					<h3 className="mb-3 font-semibold">Review transaction summary · {selected.accountMode} account</h3>
					<div className="grid gap-2 text-sm sm:grid-cols-2">
						<p>Selected user: <b>{selected.name}</b></p><p>Account identifier: <b>{selected.accountIdentifier}</b></p>
						<p>Current available balance: <b>{money(selectedWallet?.availableBalance,currency)}</b></p><p>Amount to credit: <b>{money(amount,currency)}</b></p>
						<p className="sm:col-span-2">Expected available balance after credit: <b>{expectedBalance===null?'—':money(expectedBalance,currency)}</b></p>
					</div>
				</div>
				<label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={reviewed} onChange={event=>setReviewed(event.target.checked)}/><span>I reviewed and confirmed the selected user, currency, amount, and expected balance. This action posts an immediate, auditable wallet credit.</span></label>
				<button className="btn min-h-11 w-full sm:w-auto" type="submit" disabled={busy||!reviewed||!amount||!Number.isFinite(amountNumber)||amountNumber<=0}>{busy?'Submitting credit…':'CREDIT USER WALLET'}</button>
				<p className="flex items-start gap-2 text-xs opacity-70"><ShieldCheck size={15} className="shrink-0"/>Server-side administrator authorization, single-admin policy, idempotency, and atomic ledger posting are enforced for every credit.</p>
			</form>}
		</section>

		<section className="account-panel card mt-5 p-5">
			<div className="account-panel-title"><div><span className="account-kicker">IMMUTABLE ADMIN AUDIT HISTORY</span><h2><WalletCards size={17} className="gold"/> Direct User Deposit history</h2></div></div>
			<div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
				<label className="grid gap-1 text-xs">User<input className="form-input" value={historyUser} onChange={event=>setHistoryUser(event.target.value)} placeholder="Name, email, or user ID"/></label>
				<label className="grid gap-1 text-xs">From date<input className="form-input" type="date" value={from} onChange={event=>setFrom(event.target.value)}/></label>
				<label className="grid gap-1 text-xs">To date<input className="form-input" type="date" value={to} onChange={event=>setTo(event.target.value)}/></label>
				<label className="grid gap-1 text-xs">Transaction reference<input className="form-input" value={historyReference} onChange={event=>setHistoryReference(event.target.value)} placeholder="Search reference"/></label>
				<label className="grid gap-1 text-xs">Currency<select className="form-input" value={historyCurrency} onChange={event=>setHistoryCurrency(event.target.value)}><option value="">All currencies</option>{currencies.map(code=><option key={code}>{code}</option>)}</select></label>
			</div>
			{history.length?<div className="overflow-x-auto"><table className="w-full min-w-[980px] text-left text-sm"><thead><tr className="border-b border-white/10 text-xs opacity-70"><th className="p-2">Transaction / recipient</th><th className="p-2">Amount</th><th className="p-2">Previous → new balance</th><th className="p-2">Administrator / reason</th><th className="p-2">Timestamp / status</th></tr></thead><tbody>
				{history.map(row=><tr key={row.id} className="border-b border-white/5 align-top"><td className="p-2"><b>{row.reference}</b><small className="mt-1 block">{row.user.name} · {row.user.email||row.user.accountIdentifier}</small><small className="block opacity-60">{row.user.id}</small>{row.internalReference&&<small className="block opacity-60">Internal ref: {row.internalReference}</small>}</td><td className="p-2 font-semibold">{money(row.amount,row.currency)}</td><td className="p-2">{row.previousBalance===null||row.newBalance===null?'—':`${money(row.previousBalance,row.currency)} → ${money(row.newBalance,row.currency)}`}</td><td className="p-2">{row.admin?.name||row.admin?.email||'—'}<small className="mt-1 block opacity-70">{row.reason||'No reason supplied'}</small></td><td className="p-2"><time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time><small className="mt-1 block">{row.status==='COMPLETED'?'SUCCESSFUL':row.status}</small></td></tr>)}
			</tbody></table></div>:<p className="account-panel-subtitle">No direct deposits match these filters.</p>}
		</section>
	</main>;
}
