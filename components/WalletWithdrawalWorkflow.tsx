'use client';

import {useCallback,useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import {Check,ChevronLeft,ChevronRight,ShieldCheck,Trash2} from 'lucide-react';
import {calculateWithdrawalAmounts,getWithdrawalEligibilityIssue,MAX_REAL_WITHDRAWAL_USD,MIN_REAL_WITHDRAWAL_USD,REQUIRED_REAL_WITHDRAWAL_RESERVE_USD,WITHDRAWAL_COMMISSION_PERCENT} from '@/lib/withdrawal-fee';
import {formatUsd} from '@/lib/currency-format';
import {fetchWithTimeout} from '@/lib/client-fetch';

type Beneficiary={id:string;nickname:string;countryCode:string;currency:string;maskedLabel:string;accountType:string;preferred:boolean};
type BeneficiaryDetails={fullName:string;bankName:string;accountNumber:string;countryCode:string;currency:string;accountType:string;bankCode?:string;routingCode?:string;swiftBic?:string;iban?:string;branchName?:string;beneficiaryAddress?:string;description?:string;preferred?:boolean};
type Profile={kycStatus:string;verificationProfileSubmitted:boolean;withdrawalEnabled:boolean;accountRestricted:boolean;restrictionReason:string|null;canWithdraw?:boolean};
type Wallet={accountMode:'DEMO'|'REAL';withdrawableBalance:string|number|null};
type BeneficiaryForm=BeneficiaryDetails&{nickname:string};

const stages=['MY BENEFICIARIES','Withdrawal details','Review','Submit'];
const initialForm:BeneficiaryForm={fullName:'',bankName:'',accountNumber:'',countryCode:'US',currency:'USD',accountType:'PERSONAL',bankCode:'',routingCode:'',swiftBic:'',iban:'',branchName:'',beneficiaryAddress:'',description:'',nickname:'',preferred:false};

export default function WalletWithdrawalWorkflow({onSubmitted}:{onSubmitted:()=>void}){
	const [step,setStep]=useState(1);
	const [beneficiaries,setBeneficiaries]=useState<Beneficiary[]>([]);
	const [beneficiaryId,setBeneficiaryId]=useState('');
	const [form,setForm]=useState<BeneficiaryForm>(initialForm);
	const [editingId,setEditingId]=useState('');
	const [wallet,setWallet]=useState<Wallet|null>(null);
	const [profile,setProfile]=useState<Profile|null>(null);
	const [amount,setAmount]=useState('');
	const [reason,setReason]=useState('');
	const [password,setPassword]=useState('');
	const [confirmed,setConfirmed]=useState(false);
	const [loading,setLoading]=useState(true);
	const [busy,setBusy]=useState(false);
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');
	const [requestReference,setRequestReference]=useState('');
	const [idempotencyKey,setIdempotencyKey]=useState('');
	const [idempotencyFingerprint,setIdempotencyFingerprint]=useState('');

	const available=wallet?.withdrawableBalance===null||wallet?.withdrawableBalance===undefined?null:Number(wallet.withdrawableBalance);
	const selected=beneficiaries.find(item=>item.id===beneficiaryId)||null;
	const amounts=useMemo(()=>calculateWithdrawalAmounts(amount),[amount]);
	const profileBlocked=!!profile&&(profile.accountRestricted||!profile.withdrawalEnabled||profile.kycStatus!=='APPROVED'||!profile.verificationProfileSubmitted||profile.canWithdraw===false);
	const currentFingerprint=JSON.stringify({beneficiaryId,amount:Number(amount),currency:'USD',note:reason||undefined});

	const load=useCallback(async()=>{
		setLoading(true);
		setError('');
		try{
			const [walletResponse,profileResponse,beneficiaryResponse]=await Promise.all([
				fetchWithTimeout('/api/wallet',{cache:'no-store'},10_000),
				fetchWithTimeout('/api/profile',{cache:'no-store'},10_000),
				fetchWithTimeout('/api/wallet/withdrawal-beneficiaries',{cache:'no-store'},10_000),
			]);
			const [walletResult,profileResult,beneficiaryResult]=await Promise.all([walletResponse.json(),profileResponse.json(),beneficiaryResponse.json()]);
			if(!walletResponse.ok)throw new Error(walletResult.error||'Wallet balance is unavailable.');
			if(!profileResponse.ok)throw new Error(profileResult.error||'Withdrawal eligibility is unavailable.');
			if(!beneficiaryResponse.ok)throw new Error(beneficiaryResult.error||'Saved beneficiaries are unavailable.');
			if(walletResult.accountMode!=='REAL')throw new Error('Withdrawals are available in Real mode only.');
			const saved=Array.isArray(beneficiaryResult.beneficiaries)?beneficiaryResult.beneficiaries as Beneficiary[]:[];
			setWallet(walletResult as Wallet);
			setProfile(profileResult as Profile);
			setBeneficiaries(saved);
			setBeneficiaryId(current=>saved.some(item=>item.id===current)?current:saved.find(item=>item.preferred)?.id||'');
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to load withdrawal information.')}
		finally{setLoading(false)}
	},[]);

	useEffect(()=>{void load()},[load]);

	function updateForm<K extends keyof BeneficiaryForm>(key:K,value:BeneficiaryForm[K]){
		setForm(current=>({...current,[key]:value}));
	}

	async function saveBeneficiary(){
		setBusy(true);setError('');setMessage('');
		try{
			const endpoint=editingId?`/api/wallet/withdrawal-beneficiaries/${encodeURIComponent(editingId)}`:'/api/wallet/withdrawal-beneficiaries';
			const response=await fetchWithTimeout(endpoint,{method:editingId?'PATCH':'POST',headers:{'content-type':'application/json'},body:JSON.stringify(form)},10_000);
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to save this beneficiary.');
			setBeneficiaryId(result.beneficiary.id);
			setEditingId('');setForm(initialForm);setMessage('Beneficiary saved securely.');
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to save this beneficiary.')}
		finally{setBusy(false)}
	}

	async function editBeneficiary(id:string){
		setBusy(true);setError('');setMessage('');
		try{
			const response=await fetchWithTimeout(`/api/wallet/withdrawal-beneficiaries/${encodeURIComponent(id)}`,{cache:'no-store'},10_000);
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to open beneficiary details.');
			setEditingId(id);setBeneficiaryId(id);setForm({...initialForm,...result.beneficiary.details,nickname:result.beneficiary.nickname});
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to open beneficiary details.')}
		finally{setBusy(false)}
	}

	async function removeBeneficiary(id:string){
		if(!window.confirm('Remove this saved beneficiary?'))return;
		setBusy(true);setError('');setMessage('');
		try{
			const response=await fetchWithTimeout(`/api/wallet/withdrawal-beneficiaries/${encodeURIComponent(id)}`,{method:'DELETE'},10_000);
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to remove this beneficiary.');
			if(beneficiaryId===id)setBeneficiaryId('');
			if(editingId===id){setEditingId('');setForm(initialForm)}
			setMessage('Beneficiary removed.');
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to remove this beneficiary.')}
		finally{setBusy(false)}
	}

	function continueToDetails(){
		if(!selected){setError('Select or add a bank beneficiary to continue.');return}
		if(selected.currency!=='USD'){setError('The selected beneficiary currency must match the supported USD wallet. No currency conversion is available.');return}
		if(!profile||profileBlocked){setError(profile?.restrictionReason||'Your account does not currently meet withdrawal eligibility requirements.');return}
		if(available===null){setError('Available wallet balance could not be verified.');return}
		setError('');setStep(2);
	}

	function continueToReview(){
		const numeric=Number(amount);
		const issue=getWithdrawalEligibilityIssue(numeric,available);
		if(!Number.isFinite(numeric)||numeric<=0){setError('Enter a withdrawal amount greater than zero.');return}
		if(issue==='BELOW_MINIMUM'){setError(`The minimum withdrawal is ${formatUsd(MIN_REAL_WITHDRAWAL_USD)}.`);return}
		if(issue==='ABOVE_MAXIMUM'){setError(`The maximum withdrawal is ${formatUsd(MAX_REAL_WITHDRAWAL_USD)}.`);return}
		if(issue==='INSUFFICIENT_RESERVE'){setError(`Keep ${formatUsd(REQUIRED_REAL_WITHDRAWAL_RESERVE_USD)} available after this request and other reservations.`);return}
		if(amounts.feeCents<=0||amounts.netCents<=0){setError('The withdrawal amount is too small after the configured fee.');return}
		setError('');setConfirmed(false);setStep(3);
	}

	async function submit(){
		if(busy||!confirmed||!selected||!password)return;
		const key=idempotencyKey&&idempotencyFingerprint===currentFingerprint?idempotencyKey:window.crypto.randomUUID();
		setIdempotencyKey(key);setIdempotencyFingerprint(currentFingerprint);
		setBusy(true);setError('');setMessage('');setStep(4);
		try{
			const reauthResponse=await fetchWithTimeout('/api/security/reauth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password})},10_000);
			const reauthResult=await reauthResponse.json();
			if(!reauthResponse.ok)throw new Error(reauthResult.error||'Verify your identity before requesting a withdrawal.');
			const response=await fetchWithTimeout('/api/wallet',{method:'POST',headers:{'Idempotency-Key':key,'content-type':'application/json'},body:JSON.stringify({type:'WITHDRAWAL',amount:Number(amount),currency:'USD',withdrawalDestinationId:beneficiaryId,note:reason||undefined})},15_000);
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to submit the withdrawal.');
			setRequestReference(result.id||'');
			setMessage('Your withdrawal request was submitted. The requested funds are reserved while it awaits administrator review; no external payout has been made.');
			setPassword('');
			onSubmitted();
		}catch(exception){setStep(3);setError(exception instanceof Error?exception.message:'Unable to submit the withdrawal.')}
		finally{setBusy(false)}
	}

	const validBeneficiary= form.fullName.trim().length>=2&&form.bankName.trim().length>=2&&(form.accountNumber.trim().length>=6||(form.iban?.trim().length||0)>=2)&&/^[A-Za-z]{2}$/.test(form.countryCode)&&/^[A-Za-z]{3}$/.test(form.currency);

	return <section className="account-panel card p-5" data-withdrawal-wizard>
		<header className="account-panel-title"><div><span className="account-kicker">Real ACCOUNT · WITHDRAWAL</span><h2>Withdraw funds</h2><p className="account-panel-subtitle">Reserved funds remain traceable until review and payout processing are complete.</p></div><ShieldCheck size={18} className="gold" aria-hidden="true"/></header>
		<ol className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Withdrawal steps">{stages.map((label,index)=><li key={label} aria-current={step===index+1?'step':undefined} className={`rounded-lg border px-3 py-2 text-xs ${step===index+1?'border-gold/60 text-gold':'border-white/10 muted'}`}><span className="mr-2">{index+1}</span>{label}</li>)}</ol>
		{error&&<p className="mt-4 text-sm text-loss" role="alert">{error}</p>}
		{message&&<p className="mt-4 text-sm text-profit" role="status">{message}</p>}
		{loading?<p className="account-empty mt-4" role="status">Loading wallet, eligibility, and saved beneficiaries…</p>:step===1?<div className="mt-5 grid gap-4">
			<section className="rounded-xl border border-white/10 p-4" aria-labelledby="my-beneficiaries-heading">
				<h3 id="my-beneficiaries-heading" className="font-semibold">MY BENEFICIARIES</h3>
				<p className="mt-1 text-sm muted">Bank destinations are encrypted at rest and shown masked unless you open an owner-authenticated edit form.</p>
				{beneficiaries.length?<div className="mt-3 grid gap-2">{beneficiaries.map(item=><div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 p-3">
					<label className="flex min-w-0 items-center gap-3 text-sm"><input type="radio" name="withdrawal-beneficiary" value={item.id} checked={beneficiaryId===item.id} onChange={()=>setBeneficiaryId(item.id)}/><span className="min-w-0"><b>{item.nickname}</b><small className="block muted">{item.maskedLabel} · {item.countryCode} · {item.currency} · {item.accountType.replaceAll('_',' ')}{item.preferred?' · Preferred':''}</small></span></label>
					<div className="flex gap-3"><button type="button" className="text-link" disabled={busy} onClick={()=>void editBeneficiary(item.id)}>Edit</button><button type="button" className="text-link text-loss" disabled={busy} onClick={()=>void removeBeneficiary(item.id)} aria-label={`Remove ${item.nickname}`}><Trash2 size={14}/>Remove</button></div>
				</div>)}</div>:<p className="mt-3 text-sm muted">No bank beneficiaries saved yet.</p>}
			</section>
			<details className="rounded-xl border border-white/10 p-4" open={Boolean(editingId)}>
				<summary className="min-h-10 cursor-pointer font-medium">{editingId?'Edit beneficiary':'Add a bank beneficiary'}</summary>
				<div className="mt-3 grid gap-3 sm:grid-cols-2">
					<label className="account-label">Beneficiary full name<input className="input mt-1 min-h-11" autoComplete="name" maxLength={120} value={form.fullName} onChange={event=>updateForm('fullName',event.target.value)}/></label>
					<label className="account-label">Bank name<input className="input mt-1 min-h-11" autoComplete="organization" maxLength={120} value={form.bankName} onChange={event=>updateForm('bankName',event.target.value)}/></label>
					<label className="account-label">Account number<input className="input mt-1 min-h-11" autoComplete="off" maxLength={34} value={form.accountNumber} onChange={event=>updateForm('accountNumber',event.target.value)}/></label>
					<label className="account-label">Account type<select className="input mt-1 min-h-11" value={form.accountType} onChange={event=>updateForm('accountType',event.target.value)}><option value="PERSONAL">Personal</option><option value="BUSINESS">Business</option><option value="SAVINGS">Savings</option><option value="CURRENT">Current / checking</option><option value="INTERNATIONAL">International</option><option value="OTHER">Other</option></select></label>
					<label className="account-label">Country code<input className="input mt-1 min-h-11" autoComplete="country" minLength={2} maxLength={2} value={form.countryCode} onChange={event=>updateForm('countryCode',event.target.value.toUpperCase())}/></label>
					<label className="account-label">Currency<input className="input mt-1 min-h-11" maxLength={3} value={form.currency} onChange={event=>updateForm('currency',event.target.value.toUpperCase())}/></label>
					<label className="account-label">IBAN, where applicable<input className="input mt-1 min-h-11" autoComplete="off" maxLength={34} value={form.iban||''} onChange={event=>updateForm('iban',event.target.value.toUpperCase())}/></label>
					<label className="account-label">SWIFT/BIC<input className="input mt-1 min-h-11" maxLength={11} value={form.swiftBic||''} onChange={event=>updateForm('swiftBic',event.target.value.toUpperCase())}/></label>
					<label className="account-label">Bank code (optional)<input className="input mt-1 min-h-11" maxLength={32} value={form.bankCode||''} onChange={event=>updateForm('bankCode',event.target.value)}/></label>
					<label className="account-label">Routing / sort code (optional)<input className="input mt-1 min-h-11" maxLength={32} value={form.routingCode||''} onChange={event=>updateForm('routingCode',event.target.value)}/></label>
					<label className="account-label">Branch (optional)<input className="input mt-1 min-h-11" maxLength={120} value={form.branchName||''} onChange={event=>updateForm('branchName',event.target.value)}/></label>
					<label className="account-label">Beneficiary address (optional)<input className="input mt-1 min-h-11" maxLength={300} value={form.beneficiaryAddress||''} onChange={event=>updateForm('beneficiaryAddress',event.target.value)}/></label>
					<label className="account-label">Nickname<input className="input mt-1 min-h-11" maxLength={80} value={form.nickname} onChange={event=>updateForm('nickname',event.target.value)}/></label>
					<label className="account-label">Description (optional)<input className="input mt-1 min-h-11" maxLength={120} value={form.description||''} onChange={event=>updateForm('description',event.target.value)}/></label>
					<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.preferred===true} onChange={event=>updateForm('preferred',event.target.checked)}/>Set as preferred beneficiary</label>
				</div>
				<div className="mt-3 flex flex-wrap gap-2"><button type="button" className="btn min-h-11 bg-gold text-black" disabled={busy||!validBeneficiary} onClick={()=>void saveBeneficiary()}>{busy?'Saving…':editingId?'Update beneficiary':'Save beneficiary securely'}</button>{editingId&&<button type="button" className="btn min-h-11 bg-white/5" disabled={busy} onClick={()=>{setEditingId('');setForm(initialForm)}}>Cancel edit</button>}</div>
			</details>
			{profile?.accountRestricted&&<p className="account-callout">{profile.restrictionReason||'Your account is restricted from withdrawals.'} <Link className="text-link" href="/support">Contact support</Link></p>}
			{profile&&profile.kycStatus!=='APPROVED'&&<p className="account-callout">Approved identity verification is required before withdrawal. <Link className="text-link" href="/kyc">Open verification</Link></p>}
			{profile?.canWithdraw===false&&<p className="account-callout">Withdrawals become available after the first completed investment trade.</p>}
			<div className="flex justify-end"><button type="button" className="btn min-h-11 bg-gold text-black" disabled={!selected||!wallet||!profile||profileBlocked||available===null} onClick={continueToDetails}>Continue to withdrawal details <ChevronRight size={15}/></button></div>
		</div>:step===2?<div className="mt-5 grid gap-4">
			<div className="rounded-xl border border-white/10 p-4"><div className="text-sm muted">Selected beneficiary</div><div className="mt-1 font-medium">{selected?.nickname||'Not selected'}</div><div className="text-sm muted">{selected?.maskedLabel} · {selected?.countryCode} · {selected?.accountType.replaceAll('_',' ')}</div><button type="button" className="text-link mt-2" onClick={()=>setStep(1)}><ChevronLeft size={14}/>Change beneficiary</button></div>
			<div className="rounded-xl border border-gold/20 bg-gold/5 p-4"><span className="text-sm muted">Available after existing reservations</span><strong className="mt-1 block text-2xl">{available===null?'Unavailable':formatUsd(available)}</strong></div>
			<label className="account-label">Withdrawal amount (USD)<input className="input mt-1 min-h-11" type="number" min={MIN_REAL_WITHDRAWAL_USD} max={MAX_REAL_WITHDRAWAL_USD} step="0.01" inputMode="decimal" value={amount} onChange={event=>setAmount(event.target.value)} required/><small className="text-xs muted">Minimum {formatUsd(MIN_REAL_WITHDRAWAL_USD)} · maximum {formatUsd(MAX_REAL_WITHDRAWAL_USD)} · retain {formatUsd(REQUIRED_REAL_WITHDRAWAL_RESERVE_USD)} after reservations.</small></label>
			<label className="account-label">Withdrawal reason (optional)<textarea className="input mt-1 min-h-20" maxLength={500} value={reason} onChange={event=>setReason(event.target.value)}/></label>
			<div className="rounded-xl border border-white/10 p-4 text-sm"><div className="flex justify-between gap-3"><span>Requested / reserved</span><b>{amount?formatUsd(Number(amount)):formatUsd(0)}</b></div><div className="mt-2 flex justify-between gap-3"><span>Configured internal fee ({WITHDRAWAL_COMMISSION_PERCENT}%)</span><b>{formatUsd(amounts.feeCents/100)}</b></div><div className="mt-2 flex justify-between gap-3"><span>Estimated payout after fee</span><b>{formatUsd(amounts.netCents/100)}</b></div><p className="mt-2 text-xs muted">The existing wallet policy applies this fee only when the payout is completed and the internal ledger debit is posted.</p></div>
			<div className="flex flex-wrap justify-between gap-2"><button type="button" className="btn min-h-11 bg-white/5" onClick={()=>setStep(1)}><ChevronLeft size={15}/>Back</button><button type="button" className="btn min-h-11 bg-gold text-black" onClick={continueToReview}>Review withdrawal <ChevronRight size={15}/></button></div>
		</div>:step===3?<div className="mt-5 grid gap-4">
			<h3 className="text-lg font-semibold">Review withdrawal</h3>
			<dl className="grid gap-3 rounded-xl border border-white/10 p-4 text-sm sm:grid-cols-2">
				<div><dt className="muted">Beneficiary</dt><dd className="mt-1">{selected?.nickname} · {selected?.countryCode}</dd></div>
				<div><dt className="muted">Bank destination</dt><dd className="mt-1">{selected?.maskedLabel} · {selected?.accountType.replaceAll('_',' ')}</dd></div>
				<div><dt className="muted">Amount reserved</dt><dd className="mt-1">{formatUsd(Number(amount))}</dd></div>
				<div><dt className="muted">Configured fee</dt><dd className="mt-1">{formatUsd(amounts.feeCents/100)}</dd></div>
				<div><dt className="muted">Estimated payout after fee</dt><dd className="mt-1">{formatUsd(amounts.netCents/100)}</dd></div>
				<div><dt className="muted">Reason</dt><dd className="mt-1">{reason||'Not provided'}</dd></div>
			</dl>
			<p className="text-sm muted">Submission reserves the requested funds immediately. Approval does not claim that a bank transfer has completed; an administrator records the external payout separately.</p>
			<label className="account-label">Current password<input className="input mt-1 min-h-11" type="password" autoComplete="current-password" maxLength={128} value={password} onChange={event=>setPassword(event.target.value)} required/></label>
			<label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} required/><span>I confirm the beneficiary and withdrawal details are correct, and understand the amount will be reserved for review.</span></label>
			<div className="flex flex-wrap justify-between gap-2"><button type="button" className="btn min-h-11 bg-white/5" onClick={()=>setStep(2)}><ChevronLeft size={15}/>Back</button><button type="button" className="btn min-h-11 bg-gold text-black" disabled={!confirmed||!password||busy} onClick={()=>void submit()}>{busy?'Submitting…':'Submit withdrawal'} <Check size={15}/></button></div>
		</div>:<div className="mt-5 rounded-xl border border-profit/25 p-5" role="status"><h3 className="text-lg font-semibold text-profit">Withdrawal submitted for review</h3><p className="mt-2 text-sm">Your requested amount is reserved and pending administrator review. No external payout has been made.</p>{requestReference&&<p className="mt-3 break-all font-mono text-xs">Reference: {requestReference}</p>}<Link className="text-link mt-3 inline-flex" href="/wallet/transactions">View transaction history</Link></div>}
	</section>;
}
