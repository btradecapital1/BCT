'use client';

import {useCallback,useEffect,useMemo,useState} from 'react';
import {Copy,WalletCards} from 'lucide-react';
import Image from 'next/image';
import {useSession} from 'next-auth/react';
import {useSearchParams} from 'next/navigation';
import {openPrivateFile} from '@/lib/private-file-client';

type Address={id:string;asset:string;network:string;address:string;memo:string|null;displayName:string;instructions:string;minimumAmount:string|number;requiredConfirmations:number;uniqueMemoRequired:boolean;qrDataUrl:string};
type Deposit={id:string;asset:string;network:string;receivingAddress:string;amount:string|number;status:string;transactionHash:string|null;submittedAt:string;creditedUsdAmount:string|number|null;hasEvidence?:boolean};

const assets=['BTC','ETH','USDT','USDC'] as const;

export default function WalletCryptoDepositExperience(){
	const {data:session,status}=useSession();
	const searchParams=useSearchParams();
	const accountMode=session?.user?.accountMode;
	const [asset,setAsset]=useState('BTC');
	const [network,setNetwork]=useState('Bitcoin');
	const [addresses,setAddresses]=useState<Address[]>([]);
	const [addressId,setAddressId]=useState('');
	const [amount,setAmount]=useState('');
	const [intendedUsd,setIntendedUsd]=useState('');
	const [transactionHash,setTransactionHash]=useState('');
	const [memo,setMemo]=useState('');
	const [note,setNote]=useState('');
	const [evidence,setEvidence]=useState<File|null>(null);
	const [readyToSubmit,setReadyToSubmit]=useState(false);
	const [deposits,setDeposits]=useState<Deposit[]>([]);
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');
	const [busy,setBusy]=useState(false);

	const selected=addresses.find(item=>item.id===addressId)||null;
	const compatibleNetworks=useMemo(()=>asset==='BTC'?['Bitcoin']:asset==='ETH'?['Ethereum','BNB Smart Chain','Polygon']:['Ethereum','TRON','BNB Smart Chain','Polygon'],[asset]);

	const load=useCallback(async()=>{
		if(status!=='authenticated'||accountMode!=='REAL')return;
		try{
			const [addressResponse,depositResponse]=await Promise.all([
				fetch(`/api/wallet/crypto/deposit-addresses?asset=${encodeURIComponent(asset)}&network=${encodeURIComponent(network)}`,{cache:'no-store'}),
				fetch('/api/wallet/crypto/deposits',{cache:'no-store'}),
			]);
			const addressData=await addressResponse.json();
			const depositData=await depositResponse.json();
			if(addressResponse.ok)setAddresses(addressData.addresses||[]);
			else setAddresses([]);
			if(depositResponse.ok)setDeposits(depositData.deposits||[]);
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to load crypto deposit information.')}
	},[accountMode,asset,network,status]);

	useEffect(()=>{void load()},[load]);
	useEffect(()=>{if(!compatibleNetworks.includes(network))setNetwork(compatibleNetworks[0])},[compatibleNetworks,network]);
	useEffect(()=>{setAddressId('')},[asset,network]);
	useEffect(()=>{setReadyToSubmit(false)},[asset,network,addressId]);

	async function copyAddress(){
		if(!selected)return;
		try{
			await navigator.clipboard.writeText(selected.address);
			setReadyToSubmit(true);
			setMessage('Complete receiving address copied. Continue with the required deposit form.');
		}catch{
			setError('Clipboard access is unavailable. Use Skip copying to continue to the same deposit form.');
		}
	}

	async function submit(event:React.FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!selected){setError('Select an active receiving address.');return}
		if(!readyToSubmit){setError('Copy the receiving address or choose Skip copying before continuing.');return}
		if(!evidence){setError('Upload payment evidence to submit this request.');return}
		setBusy(true);setError('');setMessage('');
		try{
			const body=new FormData();
			body.set('addressId',selected.id);
			body.set('asset',asset);
			body.set('network',network);
			body.set('amount',amount);
			if(intendedUsd)body.set('intendedUsdAmount',intendedUsd);
			if(transactionHash.trim())body.set('transactionHash',transactionHash.trim());
			if(memo.trim())body.set('submittedMemo',memo.trim());
			if(note.trim())body.set('note',note.trim());
			body.set('evidence',evidence);
			const response=await fetch('/api/wallet/crypto/deposits',{method:'POST',headers:{'Idempotency-Key':crypto.randomUUID()},body});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to submit the deposit.');
			setMessage('Deposit details submitted for administrator manual review. No funds have been credited.');
			setAmount('');setIntendedUsd('');setTransactionHash('');setMemo('');setNote('');setEvidence(null);setReadyToSubmit(false);
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to submit the deposit.')}
		finally{setBusy(false)}
	}

	async function openEvidence(depositId:string){
		const userId=session?.user?.id;
		if(!userId){setError('Sign in again to view this evidence.');return}
		try{await openPrivateFile(`/api/wallet/crypto/deposits/${encodeURIComponent(depositId)}/evidence`,userId,userId,'receipt')}
		catch(exception){setError(exception instanceof Error?exception.message:'Evidence is unavailable.')}
	}

	if(status!=='authenticated'||accountMode!=='REAL'||searchParams.get('action')==='DEPOSIT'||searchParams.get('action')==='WITHDRAWAL'||searchParams.get('type')==='DEPOSIT'||searchParams.get('type')==='WITHDRAWAL')return null;

	return <section className="account-panel card p-5 mt-5" data-section="crypto-deposit">
		<div className="account-panel-title"><div><span className="account-kicker">Real ACCOUNT · MANUAL REVIEW</span><h2><WalletCards size={17} className="gold"/> Crypto deposit</h2></div></div>
		{error&&<div className="account-callout mb-3" role="alert">{error}</div>}
		{message&&<div className="account-callout mb-3" role="status">{message}</div>}
		<div className="grid gap-4 md:grid-cols-2">
			<div className="grid gap-3">
				<div className="grid gap-3 sm:grid-cols-2">
					<label className="grid gap-1 text-sm">Cryptocurrency<select className="form-input" value={asset} onChange={event=>setAsset(event.target.value)}>{assets.map(value=><option key={value}>{value}</option>)}</select></label>
					<label className="grid gap-1 text-sm">Network<select className="form-input" value={network} onChange={event=>setNetwork(event.target.value)}>{compatibleNetworks.map(value=><option key={value} value={value}>{value}{value==='Bitcoin'?' mainnet':''}</option>)}</select><small className="opacity-70">Send only on the selected network; using another network may result in permanent loss.</small></label>
				</div>
				<label className="grid gap-1 text-sm">Receiving address<select className="form-input" value={addressId} onChange={event=>setAddressId(event.target.value)}><option value="">Select an active address</option>{addresses.map(item=><option key={item.id} value={item.id}>{item.displayName} · {item.address.slice(0,14)}…</option>)}</select></label>
				{selected&&<div className="rounded border border-white/10 p-3">
					<div className="flex items-start gap-3"><Image src={selected.qrDataUrl} alt={`QR code for ${selected.asset} deposit address`} width={128} height={128} unoptimized className="h-32 w-32 rounded bg-white p-1"/><div className="min-w-0"><b>{selected.displayName} · {selected.asset} · {selected.network}{selected.network==='Bitcoin'?' mainnet':''}</b><p className="break-all text-sm">{selected.address}</p><div className="mt-2 flex flex-wrap gap-3"><button type="button" className="text-link inline-flex items-center gap-1" onClick={()=>void copyAddress()}><Copy size={14}/>Copy address and continue</button><button type="button" className="text-link" onClick={()=>{setReadyToSubmit(true);setError('');setMessage('Address copy skipped. Complete the same deposit form to submit for review.')}}>Skip copying, continue</button></div></div></div>
					{(selected.memo||selected.uniqueMemoRequired)&&<p className="mt-2 text-sm"><b>Memo / tag:</b> {selected.memo||'Unique memo required in your submission'}</p>}
					<p className="mt-2 text-sm">{selected.instructions}</p>
					<p className="mt-1 text-xs opacity-70">Minimum {selected.minimumAmount} {selected.asset} · {selected.requiredConfirmations} confirmations expected for independent verification</p>
				</div>}
			</div>
			<form className="grid gap-3" onSubmit={submit}>
				<label className="grid gap-1 text-sm">Intended crypto amount<input className="form-input" type="number" min="0" step="any" value={amount} onChange={event=>setAmount(event.target.value)} required/></label>
				<label className="grid gap-1 text-sm">Intended USD value (optional)<input className="form-input" type="number" min="0" step="any" value={intendedUsd} onChange={event=>setIntendedUsd(event.target.value)}/></label>
				<label className="grid gap-1 text-sm">Transaction hash (optional)<input className="form-input" value={transactionHash} onChange={event=>setTransactionHash(event.target.value)} maxLength={256} placeholder="Paste only if already submitted on-chain"/><small className="opacity-70">A submitted reference does not automatically credit your balance; an administrator must complete manual review.</small></label>
				<label className="grid gap-1 text-sm">Memo / destination tag (if required)<input className="form-input" value={memo} onChange={event=>setMemo(event.target.value)} maxLength={128}/></label>
				<label className="grid gap-1 text-sm">Review note (optional)<textarea className="form-input min-h-20" value={note} onChange={event=>setNote(event.target.value)} maxLength={500}/></label>
				<label className="grid gap-1 text-sm">Payment evidence (required)<input className="form-input" type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf" onChange={event=>setEvidence(event.target.files?.[0]||null)} required/><small className="opacity-70">JPEG, PNG, WebP, or PDF · maximum 5 MB. Evidence is stored privately and is not proof of blockchain settlement.</small></label>
				<button className="btn min-h-10" type="submit" disabled={busy||!selected||!readyToSubmit||!evidence}>Submit for administrator review</button>
			</form>
		</div>
		<div className="mt-5"><h3 className="font-semibold">Deposit history</h3>{deposits.length?<div className="transaction-history-list">{deposits.map(deposit=><div className="transaction-history-row" key={deposit.id}><span className="transaction-history-main"><b>{deposit.asset} · {deposit.network}</b><small>{deposit.receivingAddress.slice(0,16)}… · {deposit.status.replaceAll('_',' ')}</small><time>{new Date(deposit.submittedAt).toLocaleString()}</time>{deposit.hasEvidence&&<button type="button" className="text-link mt-1 text-left" onClick={()=>void openEvidence(deposit.id)}>View private evidence</button>}</span><span className="transaction-history-amount">{deposit.amount} {deposit.asset}<small>{deposit.creditedUsdAmount?`${deposit.creditedUsdAmount} USD credited internally`: 'No automatic credit'}</small></span></div>)}</div>:<p className="account-panel-subtitle">No crypto deposit submissions.</p>}</div>
	</section>;
}
