'use client';

import Image from 'next/image';
import {useEffect,useRef,useState} from 'react';
import {useSession} from 'next-auth/react';
import {useSearchParams} from 'next/navigation';
import {Check,ChevronLeft,ChevronRight,Copy,ShieldCheck} from 'lucide-react';

type BankInstructions={id:string;bankName:string;accountName:string;accountNumber:string;paymentEmail:string|null;currency:string;instructions:string};
type CryptoAddress={id:string;asset:string;network:string;address:string;memo:string|null;displayName:string;instructions:string;minimumAmount:string|number;requiredConfirmations:number;uniqueMemoRequired:boolean};
type Options={currency:'USD';bank:BankInstructions|null;crypto:CryptoAddress[]};
type PaymentMethod='BANK'|'CRYPTO';
type BankBeneficiary={id:string;nickname:string;countryCode:string;currency:string;maskedLabel:string;accountType:string;preferred:boolean};
type CryptoBeneficiary={id:string;nickname:string;currency:string;network:string;maskedLabel:string;preferred:boolean};
type CryptoBeneficiaryForm={label:string;cryptocurrency:'BTC'|'ETH'|'USDT'|'USDC';network:string;walletAddress:string;memo:string;preferred:boolean};
type CryptoDepositHistory={id:string;asset:string;network:string;amount:string|number;status:string;submittedAt:string;creditedUsdAmount:string|number|null;adminNote:string|null;rejectedAt:string|null};
type BankDepositHistory={id:string;amount:string|number;currency:string;status:string;createdAt:string;reviewedAt:string|null;adminNote:string|null;transactionReference:string|null};

const stages=['Deposit information','Payment evidence','Review','Submit'];

export default function WalletDepositWorkflow({onSubmitted}:{onSubmitted:()=>void}){
	const {data:session}=useSession();
	const searchParams=useSearchParams();
	const [options,setOptions]=useState<Options|null>(null);
	const [loading,setLoading]=useState(true);
	const [step,setStep]=useState(1);
	const [method,setMethod]=useState<PaymentMethod>('BANK');
	const [depositorName,setDepositorName]=useState('');
	const [amount,setAmount]=useState('');
	const [reference,setReference]=useState('');
	const [bankInstructionsId,setBankInstructionsId]=useState('');
	const [cryptoAddressId,setCryptoAddressId]=useState('');
	const [evidence,setEvidence]=useState<File|null>(null);
	const [previewUrl,setPreviewUrl]=useState('');
	const [note,setNote]=useState('');
	const [usdEstimate,setUsdEstimate]=useState('');
	const [submittedMemo,setSubmittedMemo]=useState('');
	const [confirmed,setConfirmed]=useState(false);
	const [busy,setBusy]=useState(false);
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');
	const [submittedReference,setSubmittedReference]=useState('');
	const previewRef=useRef('');
	const [bankBeneficiaries,setBankBeneficiaries]=useState<BankBeneficiary[]>([]);
	const [bankBeneficiaryId,setBankBeneficiaryId]=useState('');
	const [bankBeneficiaryForm,setBankBeneficiaryForm]=useState({fullName:'',bankName:'',accountNumber:'',countryCode:'US',currency:'USD',accountType:'PERSONAL',nickname:'',preferred:false,iban:'',swiftBic:'',bankCode:'',routingCode:'',branchName:'',beneficiaryAddress:''});
	const [cryptoBeneficiaries,setCryptoBeneficiaries]=useState<CryptoBeneficiary[]>([]);
	const [cryptoBeneficiaryId,setCryptoBeneficiaryId]=useState('');
	const [cryptoBeneficiaryForm,setCryptoBeneficiaryForm]=useState<CryptoBeneficiaryForm>({label:'',cryptocurrency:'BTC',network:'Bitcoin',walletAddress:'',memo:'',preferred:false});
	const [cryptoHistory,setCryptoHistory]=useState<CryptoDepositHistory[]>([]);
	const [bankHistory,setBankHistory]=useState<BankDepositHistory[]>([]);

	const bank=options?.bank||null;
	const crypto=options?.crypto||[];
	const selectedCrypto=crypto.find(item=>item.id===cryptoAddressId)||null;

	useEffect(()=>{
		let active=true;
		void Promise.all([
			fetch('/api/funding/deposit-options',{cache:'no-store'}),
			fetch('/api/wallet/withdrawal-beneficiaries',{cache:'no-store'}),
			fetch('/api/wallet/crypto-beneficiaries',{cache:'no-store'}),
			fetch('/api/wallet/crypto/deposits',{cache:'no-store'}),
			fetch('/api/wallet/transactions?type=DEPOSIT&page=1',{cache:'no-store'}),
		]).then(async([optionsResponse,bankResponse,cryptoResponse,cryptoHistoryResponse,bankHistoryResponse])=>{
			const [result,bankResult,cryptoResult,cryptoHistoryResult,bankHistoryResult]=await Promise.all([optionsResponse.json(),bankResponse.json(),cryptoResponse.json(),cryptoHistoryResponse.json(),bankHistoryResponse.json()]);
			if(!optionsResponse.ok)throw new Error(result.error||'Deposit destinations are unavailable.');
			if(!bankResponse.ok)throw new Error(bankResult.error||'Saved bank beneficiaries are unavailable.');
			if(!cryptoResponse.ok)throw new Error(cryptoResult.error||'Saved crypto beneficiaries are unavailable.');
			if(active){
				setOptions(result as Options);
				if(result.bank)setBankInstructionsId(result.bank.id);
				if(result.crypto?.length)setCryptoAddressId(result.crypto[0].id);
				const banks=Array.isArray(bankResult.beneficiaries)?bankResult.beneficiaries as BankBeneficiary[]:[];
				const cryptos=Array.isArray(cryptoResult.beneficiaries)?cryptoResult.beneficiaries as CryptoBeneficiary[]:[];
				setBankBeneficiaries(banks);
				setCryptoBeneficiaries(cryptos);
				setBankBeneficiaryId(banks.find(item=>item.preferred)?.id||banks[0]?.id||'');
				setCryptoBeneficiaryId(cryptos.find(item=>item.preferred)?.id||cryptos[0]?.id||'');
				if(cryptoHistoryResponse.ok)setCryptoHistory(Array.isArray(cryptoHistoryResult.deposits)?cryptoHistoryResult.deposits as CryptoDepositHistory[]:[]);
				if(bankHistoryResponse.ok)setBankHistory(Array.isArray(bankHistoryResult.transactions)?bankHistoryResult.transactions as BankDepositHistory[]:[]);
				setError('');
			}
		}).catch(exception=>{if(active)setError(exception instanceof Error?exception.message:'Deposit destinations are unavailable.')})
			.finally(()=>{if(active)setLoading(false)});
		return()=>{active=false};
	},[]);

	useEffect(()=>{
		if(!depositorName&&session?.user?.name)setDepositorName(session.user.name);
	},[depositorName,session?.user?.name]);

	useEffect(()=>{
		const depositType=searchParams.get('depositType');
		if(depositType==='BANK'||depositType==='CRYPTO')setMethod(depositType);
	},[searchParams]);

	useEffect(()=>()=>{if(previewRef.current)URL.revokeObjectURL(previewRef.current)},[]);

	function selectEvidence(file:File|null){
		if(previewRef.current)URL.revokeObjectURL(previewRef.current);
		const next=file?URL.createObjectURL(file):'';
		previewRef.current=next;
		setPreviewUrl(next);
		setEvidence(file);
	}

	async function saveBankBeneficiary(){
		const form=bankBeneficiaryForm;
		if(!form.fullName.trim()||!form.bankName.trim()||(!form.accountNumber.trim()&&!form.iban.trim())){setError('Enter the source account holder, bank name and account identifier.');return}
		setBusy(true);setError('');setMessage('');
		try{
			const response=await fetch('/api/wallet/withdrawal-beneficiaries',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...form,nickname:form.nickname||`${form.bankName} · ${form.fullName}`})});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to save bank beneficiary.');
			setMessage('Source bank beneficiary saved.');
			const reload=await fetch('/api/wallet/withdrawal-beneficiaries',{cache:'no-store'});
			const saved=await reload.json();
			if(reload.ok){const rows=Array.isArray(saved.beneficiaries)?saved.beneficiaries as BankBeneficiary[]:[];setBankBeneficiaries(rows);setBankBeneficiaryId(result.beneficiary.id)}
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to save bank beneficiary.')}
		finally{setBusy(false)}
	}

	async function saveCryptoBeneficiary(){
		const form=cryptoBeneficiaryForm;
		if(!form.label.trim()||!form.walletAddress.trim()){setError('Enter the wallet label and receiving wallet address.');return}
		setBusy(true);setError('');setMessage('');
		try{
			const response=await fetch('/api/wallet/crypto-beneficiaries',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(form)});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to save crypto beneficiary.');
			setMessage('Source crypto beneficiary saved.');
			const reload=await fetch('/api/wallet/crypto-beneficiaries',{cache:'no-store'});
			const saved=await reload.json();
			if(reload.ok){const rows=Array.isArray(saved.beneficiaries)?saved.beneficiaries as CryptoBeneficiary[]:[];setCryptoBeneficiaries(rows);setCryptoBeneficiaryId(result.beneficiary.id)}
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to save crypto beneficiary.')}
		finally{setBusy(false)}
	}

	function destinationLabel(){
		return method==='BANK'
			?bank?`${bank.bankName} · ${bank.accountName} · ${bank.currency}`:'Bank deposit instructions are not configured'
			:selectedCrypto?`${selectedCrypto.asset} · ${selectedCrypto.network} · ${selectedCrypto.address}`:'No valid cryptocurrency receiving address is configured';
	}

	async function copy(value:string,label:string){
		try{await navigator.clipboard.writeText(value);setMessage(`${label} copied.`);setError('')}
		catch{setError('Clipboard access is unavailable. Select and copy the destination manually.')}
	}

	function nextFromInformation(){
		if(depositorName.trim().length<2){setError('Enter the depositor’s full name.');return}
		const amountValue=Number(amount);
		if(!amount.trim()||!Number.isFinite(amountValue)||amountValue<=0){setError('Enter a deposit amount greater than zero.');return}
		if(method==='BANK'&&(!bank||!bankBeneficiaryId)){setError('Add or select a source bank beneficiary and choose the configured receiving bank.');return}
		if(method==='CRYPTO'&&(!selectedCrypto||!cryptoBeneficiaryId)){setError('Add or select a source crypto beneficiary and choose the configured receiving address.');return}
		setError('');setMessage('');setStep(2);
	}

	function nextFromEvidence(){
		if(!evidence){setError('Upload a transaction screenshot or payment receipt.');return}
		if(method==='CRYPTO'&&reference.trim()&&!/^[A-Za-z0-9]{8,256}$/.test(reference.trim())){setError('Enter a valid transaction hash or leave the field blank.');return}
		setError('');setMessage('');setStep(3);
	}

	async function submit(){
		if(busy||!confirmed||!evidence)return;
		setStep(4);setBusy(true);setError('');setMessage('');
		try{
			const body=new FormData();
			body.set('depositorName',depositorName.trim());
			body.set('amount',amount.trim());
			if(reference.trim())body.set('transactionReference',reference.trim());
			body.set('evidence',evidence);
			let endpoint='/api/wallet/deposits';
			if(method==='BANK'){
				body.set('instructionsId',bankInstructionsId);
				body.set('beneficiaryId',bankBeneficiaryId);
			}else{
				if(!selectedCrypto)throw new Error('The receiving address is no longer available.');
				endpoint='/api/wallet/crypto/deposits';
				body.set('addressId',selectedCrypto.id);
				body.set('beneficiaryId',cryptoBeneficiaryId);
				body.set('asset',selectedCrypto.asset);
				body.set('network',selectedCrypto.network);
				body.set('depositorName',depositorName.trim());
				if(reference.trim())body.set('transactionHash',reference.trim());
				if(submittedMemo.trim())body.set('submittedMemo',submittedMemo.trim());
				if(usdEstimate.trim())body.set('intendedUsdAmount',usdEstimate.trim());
				if(note.trim())body.set('note',note.trim());
			}
			const response=await fetch(endpoint,{method:'POST',headers:{'Idempotency-Key':cryptoRandomId()},body});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to submit the deposit.');
			setSubmittedReference(result.reference||result.deposit?.id||result.id||'');
			setMessage('Your deposit request was submitted for administrator review. No wallet balance has been credited.');
			onSubmitted();
		}catch(exception){
			setStep(3);
			setError(exception instanceof Error?exception.message:'Unable to submit the deposit.');
		}finally{setBusy(false)}
	}

	function cryptoRandomId(){
		if(!globalThis.crypto?.randomUUID)throw new Error('A secure request identifier is unavailable in this browser.');
		return globalThis.crypto.randomUUID();
	}

	return <section className="account-panel card p-5" data-deposit-wizard>
		<header className="account-panel-title"><div><span className="account-kicker">Real ACCOUNT · DEPOSIT</span><h2>Funding request</h2><p className="account-panel-subtitle">Make a deposit. Deposits are credited only after administrator review and approval.</p></div><ShieldCheck size={18} className="gold" aria-hidden="true"/></header>
		<ol className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Deposit steps">
			{stages.map((label,index)=><li key={label} aria-current={step===index+1?'step':undefined} className={`rounded-lg border px-3 py-2 text-xs ${step===index+1?'border-gold/60 text-gold':'border-white/10 muted'}`}><span className="mr-2">{index+1}</span>{label}</li>)}
		</ol>
		{error&&<p className="mt-4 text-sm text-loss" role="alert">{error}</p>}
		{message&&<p className="mt-4 text-sm text-profit" role="status">{message}</p>}
		{loading?<p className="account-empty mt-4" role="status">Loading configured deposit destinations…</p>:step===1?<div className="mt-5 grid gap-4">
			<label className="account-label">Depositor full name<input className="input mt-1 min-h-11" autoComplete="name" value={depositorName} onChange={event=>setDepositorName(event.target.value)} maxLength={120} required/></label>
			<div className="grid gap-3 sm:grid-cols-2">
				<label className="account-label">Deposit method<select className="input mt-1 min-h-11" value={method} onChange={event=>{setMethod(event.target.value as PaymentMethod);setError('');setMessage('')}}><option value="BANK">Bank Deposit</option><option value="CRYPTO">Cryptocurrency Deposit</option></select></label>
				<label className="account-label">Deposit amount {method==='BANK'?'(USD)':selectedCrypto?`(${selectedCrypto.asset})`:''}<input className="input mt-1 min-h-11" type="number" min="0.01" max="99999999.99" step={method==='BANK'?'0.01':'any'} inputMode="decimal" value={amount} onChange={event=>setAmount(event.target.value)} required/></label>
			</div>
			{method==='BANK'?<section className="rounded-xl border border-white/10 p-4">
				<h3 className="font-semibold">1. Source bank beneficiary</h3>
				<p className="mt-1 text-sm muted">Save and reuse the bank account or institution that sent the payment. BtradeCapital does not verify bank ownership or external transfers.</p>
				{bankBeneficiaries.length?<label className="account-label mt-3">Saved source bank<select className="input mt-1 min-h-11" value={bankBeneficiaryId} onChange={event=>setBankBeneficiaryId(event.target.value)}><option value="">Select a saved beneficiary</option>{bankBeneficiaries.map(item=><option key={item.id} value={item.id}>{item.nickname} · {item.maskedLabel}</option>)}</select></label>:<p className="mt-3 text-sm muted">No source bank beneficiary saved yet.</p>}
				<details className="mt-3 rounded-lg border border-white/10 p-3">
					<summary className="cursor-pointer text-sm font-medium">Add a bank beneficiary</summary>
					<div className="mt-3 grid gap-3 sm:grid-cols-2">
						<label className="account-label">Account holder name<input className="input mt-1" value={bankBeneficiaryForm.fullName} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,fullName:event.target.value})} maxLength={120}/></label>
						<label className="account-label">Bank name<input className="input mt-1" value={bankBeneficiaryForm.bankName} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,bankName:event.target.value})} maxLength={120}/></label>
						<label className="account-label">Account number<input className="input mt-1" value={bankBeneficiaryForm.accountNumber} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,accountNumber:event.target.value})} maxLength={34}/></label>
						<label className="account-label">IBAN (where applicable)<input className="input mt-1" value={bankBeneficiaryForm.iban} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,iban:event.target.value.toUpperCase()})} maxLength={34}/></label>
						<label className="account-label">Bank country<input className="input mt-1" value={bankBeneficiaryForm.countryCode} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,countryCode:event.target.value.toUpperCase()})} maxLength={2}/></label>
						<label className="account-label">Account currency<input className="input mt-1" value={bankBeneficiaryForm.currency} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,currency:event.target.value.toUpperCase()})} maxLength={3}/></label>
						<label className="account-label">Bank code / routing details<input className="input mt-1" value={bankBeneficiaryForm.routingCode} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,routingCode:event.target.value})} maxLength={32}/></label>
						<label className="account-label">SWIFT/BIC (if applicable)<input className="input mt-1" value={bankBeneficiaryForm.swiftBic} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,swiftBic:event.target.value.toUpperCase()})} maxLength={11}/></label>
						<label className="account-label">Branch (optional)<input className="input mt-1" value={bankBeneficiaryForm.branchName} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,branchName:event.target.value})} maxLength={120}/></label>
						<label className="account-label">Nickname<input className="input mt-1" value={bankBeneficiaryForm.nickname} onChange={event=>setBankBeneficiaryForm({...bankBeneficiaryForm,nickname:event.target.value})} maxLength={80}/></label>
					</div>
					<button type="button" className="btn mt-3 min-h-10 bg-gold text-black" disabled={busy} onClick={()=>void saveBankBeneficiary()}>{busy?'Saving…':'Save source bank beneficiary'}</button>
				</details>
			</section>:<section className="rounded-xl border border-white/10 p-4">
				<h3 className="font-semibold">1. Source crypto beneficiary</h3>
				<p className="mt-1 text-sm muted">Save and reuse the wallet or account that sent the crypto deposit.</p>
				{cryptoBeneficiaries.length?<label className="account-label mt-3">Saved source wallet<select className="input mt-1 min-h-11" value={cryptoBeneficiaryId} onChange={event=>setCryptoBeneficiaryId(event.target.value)}><option value="">Select a saved beneficiary</option>{cryptoBeneficiaries.map(item=><option key={item.id} value={item.id}>{item.nickname} · {item.currency} · {item.network}</option>)}</select></label>:<p className="mt-3 text-sm muted">No source crypto beneficiary saved yet.</p>}
				<details className="mt-3 rounded-lg border border-white/10 p-3">
					<summary className="cursor-pointer text-sm font-medium">Add a crypto beneficiary</summary>
					<div className="mt-3 grid gap-3 sm:grid-cols-2">
						<label className="account-label">Beneficiary / wallet label<input className="input mt-1" value={cryptoBeneficiaryForm.label} onChange={event=>setCryptoBeneficiaryForm({...cryptoBeneficiaryForm,label:event.target.value})} maxLength={80}/></label>
						<label className="account-label">Cryptocurrency<select className="input mt-1" value={cryptoBeneficiaryForm.cryptocurrency} onChange={event=>{const cryptocurrency=event.target.value as CryptoBeneficiaryForm['cryptocurrency'];setCryptoBeneficiaryForm({...cryptoBeneficiaryForm,cryptocurrency,network:cryptocurrency==='BTC'?'Bitcoin':cryptocurrency==='ETH'?'Ethereum':'Ethereum'})}}><option>BTC</option><option>ETH</option><option>USDT</option><option>USDC</option></select></label>
						<label className="account-label">Network<input className="input mt-1" value={cryptoBeneficiaryForm.network} onChange={event=>setCryptoBeneficiaryForm({...cryptoBeneficiaryForm,network:event.target.value})} maxLength={60}/></label>
						<label className="account-label">Receiving / source wallet address<input className="input mt-1" value={cryptoBeneficiaryForm.walletAddress} onChange={event=>setCryptoBeneficiaryForm({...cryptoBeneficiaryForm,walletAddress:event.target.value})} maxLength={512}/></label>
						<label className="account-label">Memo / destination tag (if required)<input className="input mt-1" value={cryptoBeneficiaryForm.memo} onChange={event=>setCryptoBeneficiaryForm({...cryptoBeneficiaryForm,memo:event.target.value})} maxLength={128}/></label>
					</div>
					<button type="button" className="btn mt-3 min-h-10 bg-gold text-black" disabled={busy} onClick={()=>void saveCryptoBeneficiary()}>{busy?'Saving…':'Save source crypto beneficiary'}</button>
				</details>
			</section>}
			{method==='BANK'?bank?<div className="rounded-xl border border-white/10 p-4">
				<h3 className="font-semibold">Receiving bank instructions</h3>
				<dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
					<div><dt className="muted">Bank name</dt><dd className="mt-1">{bank.bankName}</dd></div>
					<div><dt className="muted">Account name</dt><dd className="mt-1">{bank.accountName}</dd></div>
					<div><dt className="muted">Account number</dt><dd className="mt-1 flex items-center gap-2 break-all"><span>{bank.accountNumber}</span><button type="button" className="text-link" onClick={()=>void copy(bank.accountNumber,'Account number')} aria-label="Copy account number"><Copy size={14}/></button></dd></div>
					<div><dt className="muted">Payment currency</dt><dd className="mt-1">{bank.currency}</dd></div>
					{bank.paymentEmail&&<div><dt className="muted">Payment email</dt><dd className="mt-1 flex items-center gap-2 break-all"><span>{bank.paymentEmail}</span><button type="button" className="text-link" onClick={()=>void copy(bank.paymentEmail!,'Payment email')} aria-label="Copy payment email"><Copy size={14}/></button></dd></div>}
				</dl>
				<p className="mt-3 text-sm muted">{bank.instructions}</p>
			</div>:<p className="account-callout" role="status">Bank deposit instructions are not configured by an administrator yet.</p>
			:<div className="grid gap-3">
				<label className="account-label">Configured receiving address<select className="input mt-1 min-h-11" value={cryptoAddressId} onChange={event=>setCryptoAddressId(event.target.value)}><option value="">Select a configured address</option>{crypto.map(item=><option key={item.id} value={item.id}>{item.displayName} · {item.asset} · {item.network}</option>)}</select></label>
				{selectedCrypto&&<div className="rounded-xl border border-white/10 p-4">
					<h3 className="font-semibold">{selectedCrypto.asset} · {selectedCrypto.network}</h3>
					<p className="mt-1 break-all font-mono text-sm">{selectedCrypto.address}</p>
					<button type="button" className="text-link mt-2 inline-flex items-center gap-1" onClick={()=>void copy(selectedCrypto.address,'Receiving address')}><Copy size={14}/>Copy address</button>
					{selectedCrypto.memo&&<p className="mt-2 text-sm"><b>Memo / tag:</b> {selectedCrypto.memo}</p>}
					{selectedCrypto.uniqueMemoRequired&&!selectedCrypto.memo&&<p className="mt-2 text-sm text-amber-200">A unique memo or tag is required. Contact support before transferring.</p>}
					<p className="mt-2 text-sm muted">{selectedCrypto.instructions}</p>
					<p className="mt-1 text-xs muted">Minimum {selectedCrypto.minimumAmount} {selectedCrypto.asset} · {selectedCrypto.requiredConfirmations} confirmations expected.</p>
					<p className="mt-3 text-sm text-amber-200">Use only the exact network shown above. A transfer on another network may be permanently lost.</p>
				</div>}
			</div>}
			<button className="btn min-h-11 bg-gold text-black" type="button" disabled={method==='BANK'?!bank:!selectedCrypto} onClick={nextFromInformation}>Continue to payment evidence <ChevronRight size={15}/></button>
		</div>:step===2?<div className="mt-5 grid gap-4">
			<p className="text-sm muted">Upload a screenshot or receipt for the payment you made to the destination shown in step 1. Supported formats: JPEG, PNG, or WebP; maximum 5 MB.</p>
			<label className="account-label">Payment evidence<input className="input mt-1 min-h-11" type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={event=>selectEvidence(event.target.files?.[0]||null)} required/></label>
			{previewUrl&&<div className="max-w-sm rounded-xl border border-white/10 p-2"><Image src={previewUrl} alt="Selected payment evidence preview" width={720} height={480} unoptimized className="max-h-72 w-full rounded object-contain"/><div className="mt-2 flex items-center justify-between gap-2"><span className="truncate text-xs muted">{evidence?.name}</span><button type="button" className="text-link" onClick={()=>selectEvidence(null)}>Remove / replace</button></div></div>}
			<label className="account-label">Transaction reference (optional)<input className="input mt-1 min-h-11" value={reference} onChange={event=>setReference(event.target.value)} maxLength={180} placeholder="Reference from your payment receipt"/></label>
			{method==='CRYPTO'&&<><label className="account-label">Memo / destination tag {selectedCrypto?.uniqueMemoRequired?'(required)':'(if provided)'}<input className="input mt-1 min-h-11" value={submittedMemo} onChange={event=>setSubmittedMemo(event.target.value)} maxLength={128} required={selectedCrypto?.uniqueMemoRequired}/></label><label className="account-label">Estimated USD value (optional)<input className="input mt-1 min-h-11" type="number" min="0.01" step="0.01" value={usdEstimate} onChange={event=>setUsdEstimate(event.target.value)}/><small className="text-xs muted">Your estimate only; an administrator independently reviews the value before any internal credit.</small></label><label className="account-label">Review note (optional)<textarea className="input mt-1 min-h-20" maxLength={300} value={note} onChange={event=>setNote(event.target.value)}/></label></>}
			<div className="flex flex-wrap gap-2"><button type="button" className="btn min-h-11 bg-white/5" onClick={()=>{setError('');setStep(1)}}><ChevronLeft size={15}/>Back</button><button type="button" className="btn min-h-11 bg-gold text-black" onClick={nextFromEvidence}>Review deposit <ChevronRight size={15}/></button></div>
		</div>:step===3?<div className="mt-5 grid gap-4">
			<h3 className="text-lg font-semibold">Review deposit details</h3>
			<dl className="grid gap-3 rounded-xl border border-white/10 p-4 text-sm sm:grid-cols-2">
				<div><dt className="muted">Depositor</dt><dd className="mt-1">{depositorName}</dd></div>
				<div><dt className="muted">Amount</dt><dd className="mt-1">{amount} {method==='BANK'?'USD':selectedCrypto?.asset}</dd></div>
				<div className="sm:col-span-2"><dt className="muted">Payment method and destination</dt><dd className="mt-1 break-all">{destinationLabel()}</dd></div>
				<div><dt className="muted">Transaction reference</dt><dd className="mt-1 break-all">{reference||'Not provided'}</dd></div>
				{method==='CRYPTO'&&<div><dt className="muted">Memo / tag</dt><dd className="mt-1 break-all">{submittedMemo||'Not provided'}</dd></div>}
				<div><dt className="muted">Evidence</dt><dd className="mt-1">{evidence?.name||'Missing'}</dd></div>
			</dl>
			{previewUrl&&<Image src={previewUrl} alt="Payment evidence preview for review" width={720} height={480} unoptimized className="max-h-72 max-w-sm rounded-xl object-contain"/>}
			<label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} required/><span>I confirm these details and understand submission does not credit my wallet. The deposit remains pending until administrator approval.</span></label>
			<div className="flex flex-wrap gap-2"><button type="button" className="btn min-h-11 bg-white/5" onClick={()=>{setError('');setStep(2)}}><ChevronLeft size={15}/>Back</button><button type="button" className="btn min-h-11 bg-gold text-black" disabled={!confirmed||busy} onClick={()=>void submit()}>{busy?'Submitting…':'Submit deposit'} <Check size={15}/></button></div>
		</div>:<div className="mt-5 rounded-xl border border-profit/25 p-5" role="status">
			<h3 className="text-lg font-semibold text-profit">Deposit submitted for review</h3>
			<p className="mt-2 text-sm">Your request is pending administrator review. No wallet funds have been credited.</p>
			{submittedReference&&<p className="mt-3 break-all font-mono text-xs">Reference: {submittedReference}</p>}
		</div>}
			<div className="mt-5 grid gap-4 lg:grid-cols-2">
				<section className="rounded-xl border border-white/10 p-4">
					<h3 className="font-semibold">Crypto deposit history</h3>
					{cryptoHistory.length?<div className="mt-3 grid gap-2">{cryptoHistory.map(item=><div className="flex items-start justify-between gap-3 border-t border-white/10 pt-3 text-sm" key={item.id}><div><b>{item.asset} · {item.network}</b><div className="muted">{new Date(item.submittedAt).toLocaleString()}</div>{item.adminNote&&<div className="mt-1 muted">Admin: {item.adminNote}</div>}</div><div className="text-right"><b>{item.amount} {item.asset}</b><div className="status-pill mt-1">{item.status.replaceAll('_',' ')}</div>{item.rejectedAt&&<div className="mt-1 text-xs muted">Decision {new Date(item.rejectedAt).toLocaleString()}</div>}</div></div>)}</div>:<p className="mt-3 text-sm muted">No crypto deposit submissions.</p>}
				</section>
				<section className="rounded-xl border border-white/10 p-4">
					<h3 className="font-semibold">Bank deposit history</h3>
					{bankHistory.length?<div className="mt-3 grid gap-2">{bankHistory.map(item=><div className="flex items-start justify-between gap-3 border-t border-white/10 pt-3 text-sm" key={item.id}><div><b>{item.transactionReference||item.id}</b><div className="muted">{new Date(item.createdAt).toLocaleString()}</div>{item.adminNote&&<div className="mt-1 muted">Admin: {item.adminNote}</div>}</div><div className="text-right"><b>{Number(item.amount).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})} {item.currency}</b><div className="status-pill mt-1">{item.status.replaceAll('_',' ')}</div>{item.reviewedAt&&<div className="mt-1 text-xs muted">Decision {new Date(item.reviewedAt).toLocaleString()}</div>}</div></div>)}</div>:<p className="mt-3 text-sm muted">No bank deposit submissions.</p>}
				</section>
			</div>
	</section>;
}
