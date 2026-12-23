'use client';

import {type FormEvent,useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import {ArrowDownLeft,ArrowLeftRight,Download,RefreshCw,ShieldCheck,Wallet} from 'lucide-react';
import Nav from '@/components/Nav';

type BankSummary={
	account:{accountIdentifier:string;status:'ACTIVE'|'FROZEN'|'CLOSED';statusReason:string|null};
	currency:string;ledgerBalance:string;available:string;reserved:string;totalCredited:string;totalDebited:string;
	walletBalance:string;walletAvailable:string;
	accountRestricted:boolean;
};
type Recipient={accountIdentifier:string;recipientName:string};
type TransactionRow={id:string;reference:string;description:string;createdAt:string;category:string;status:'COMPLETED'|'REVERSED';runningBalance:string|null;entries:Array<{type:'DEBIT'|'CREDIT';amount:string;currency:string}>};
type TransactionFilters={search:string;type:string;status:string;from:string;to:string};
type TransactionResult={transactions:TransactionRow[];page:number;pageSize:number;pageCount:number;totalCount:number;currency:string;runningBalanceAvailable:boolean};

const money=(value:string|number|undefined,currency='USD')=>value===undefined?'—':new Intl.NumberFormat(undefined,{style:'currency',currency,maximumFractionDigits:2}).format(Number(value));
const readable=(value:string)=>value.replaceAll('_',' ').toLowerCase().replace(/(^|\s)\S/g,letter=>letter.toUpperCase());
const transactionDate=(value:string)=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));

export default function AureviaBankPage(){
	const [summary,setSummary]=useState<BankSummary|null>(null);
	const [history,setHistory]=useState<TransactionResult|null>(null);
	const [page,setPage]=useState(1);
	const [filterInputs,setFilterInputs]=useState<TransactionFilters>({search:'',type:'ALL',status:'ALL',from:'',to:''});
	const [filters,setFilters]=useState<TransactionFilters>({search:'',type:'ALL',status:'ALL',from:'',to:''});
	const [fundingAmount,setFundingAmount]=useState('');
	const [fundingKey,setFundingKey]=useState('');
	const [fundingBusy,setFundingBusy]=useState(false);
	const [recipientAccountIdentifier,setRecipientAccountIdentifier]=useState('');
	const [recipient,setRecipient]=useState<Recipient|null>(null);
	const [transferAmount,setTransferAmount]=useState('');
	const [transferKey,setTransferKey]=useState('');
	const [transferBusy,setTransferBusy]=useState(false);
	const [lookupBusy,setLookupBusy]=useState(false);
	const [loading,setLoading]=useState(true);
	const [error,setError]=useState('');
	const [notice,setNotice]=useState('');

	const load=useCallback(async()=>{
		setLoading(true);
		try{
			const query=new URLSearchParams({page:String(page),type:filters.type,status:filters.status});
			if(filters.search)query.set('search',filters.search);
			if(filters.from)query.set('from',filters.from);
			if(filters.to)query.set('to',filters.to);
			const [bankResponse,historyResponse]=await Promise.all([
				fetch('/api/bank',{cache:'no-store'}),
				fetch(`/api/bank/transactions?${query}`,{cache:'no-store'}),
			]);
			const [bankData,historyData]=await Promise.all([bankResponse.json(),historyResponse.json()]);
			if(!bankResponse.ok)throw new Error(bankData.error||'Unable to load your BtradeCapital Bank account.');
			if(!historyResponse.ok)throw new Error(historyData.error||'Unable to load transaction history.');
			setSummary(bankData as BankSummary);
			setHistory(historyData as TransactionResult);
			setError('');
		}catch(exception){
			setError(exception instanceof Error?exception.message:'Unable to load BtradeCapital Bank.');
		}finally{setLoading(false)}
	},[page,filters]);

	useEffect(()=>{void load()},[load]);

	const fundingValue=Number(fundingAmount);
	const bankTransferValue=Number(transferAmount);
	const canFund=Boolean(summary&&summary.account.status==='ACTIVE'&&!summary.accountRestricted&&Number.isFinite(fundingValue)&&fundingValue>=0.01&&fundingValue<=Number(summary.walletAvailable));
	const canTransfer=Boolean(summary&&recipient&&summary.account.status==='ACTIVE'&&!summary.accountRestricted&&Number.isFinite(bankTransferValue)&&bankTransferValue>=0.01&&bankTransferValue<=Number(summary.available));

	async function submitFunding(event:FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!canFund||fundingBusy)return;
		const idempotencyKey=fundingKey||crypto.randomUUID();
		setFundingKey(idempotencyKey);
		setFundingBusy(true);setError('');setNotice('');
		try{
			const response=await fetch('/api/bank/funding',{
				method:'POST',
				headers:{'content-type':'application/json'},
				body:JSON.stringify({amount:fundingAmount,idempotencyKey}),
			});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'The bank funding transfer could not be completed.');
			setNotice(`${money(fundingAmount)} transferred from your wallet to BtradeCapital Bank. Reference: ${result.reference}`);
			setFundingAmount('');setFundingKey('');
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'The bank funding transfer could not be completed.')}
		finally{setFundingBusy(false)}
	}

	async function lookupRecipient(){
		setLookupBusy(true);setError('');setRecipient(null);
		try{
			const response=await fetch(`/api/bank/transfers?accountIdentifier=${encodeURIComponent(recipientAccountIdentifier.trim())}`,{cache:'no-store'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to verify that BtradeCapital Bank account.');
			setRecipient(result.recipient as Recipient);
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to verify that BtradeCapital Bank account.')}
		finally{setLookupBusy(false)}
	}

	async function submitTransfer(event:FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!canTransfer||transferBusy||!recipient)return;
		const idempotencyKey=transferKey||crypto.randomUUID();
		setTransferKey(idempotencyKey);
		setTransferBusy(true);setError('');setNotice('');
		try{
			const response=await fetch('/api/bank/transfers',{
				method:'POST',
				headers:{'content-type':'application/json'},
				body:JSON.stringify({recipientAccountIdentifier:recipient.accountIdentifier,amount:transferAmount,idempotencyKey}),
			});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'The bank transfer could not be completed.');
			setNotice(`${money(transferAmount)} transferred to ${recipient.recipientName}. Reference: ${result.reference}`);
			setTransferAmount('');setTransferKey('');setRecipient(null);setRecipientAccountIdentifier('');
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'The bank transfer could not be completed.')}
		finally{setTransferBusy(false)}
	}

	function applySearch(event:FormEvent<HTMLFormElement>){
		event.preventDefault();
		setPage(1);
		setFilters({...filterInputs,search:filterInputs.search.trim()});
	}

	function clearFilters(){
		const cleared:TransactionFilters={search:'',type:'ALL',status:'ALL',from:'',to:''};
		setFilterInputs(cleared);setFilters(cleared);setPage(1);
	}

	function updateFilter(field:keyof TransactionFilters,value:string){
		setFilterInputs(current=>({...current,[field]:value}));
	}

	return <div data-section="bank">
		<Nav/>
		<main className="account-page">
			<header className="account-heading">
				<div><span className="account-kicker">AUREVIA · INTERNAL PLATFORM BANK</span><h1>BtradeCapital Bank</h1></div>
				<div className="flex flex-wrap gap-2">
					<a className="btn bg-white/5" href="/api/bank/statement"><Download size={15}/>Download statement</a>
					<button className="btn bg-white/5" type="button" onClick={()=>void load()} disabled={loading}><RefreshCw size={14}/>Refresh</button>
				</div>
			</header>

			{error&&<div className="card mt-4 flex flex-wrap items-center justify-between gap-3 border border-loss/30 p-4 text-sm" role="alert"><span>{error}</span><button type="button" className="btn bg-white/10" onClick={()=>void load()}>Try again</button></div>}
			{notice&&<p className="card mt-4 border border-profit/30 p-4 text-sm text-profit" role="status">{notice}</p>}

			<section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label="Real account summary">
				<article className="card p-5"><span className="text-xs muted">AVAILABLE BANK BALANCE</span><p className="mt-2 text-2xl font-semibold">{loading? '—':money(summary?.available)}</p><small className="muted">Separate from your wallet balance</small></article>
				<article className="card p-5"><span className="text-xs muted">AVAILABLE WALLET BALANCE</span><p className="mt-2 text-2xl font-semibold">{loading? '—':money(summary?.walletAvailable)}</p><small className="muted">After wallet reservations</small></article>
				<article className="card p-5"><span className="text-xs muted">BANK FUNDS RESERVED</span><p className="mt-2 text-2xl font-semibold">{loading?'—':money(summary?.reserved)}</p></article>
				<article className="card p-5"><span className="text-xs muted">TOTAL BANK CREDITS</span><p className="mt-2 text-2xl font-semibold">{loading?'—':money(summary?.totalCredited)}</p></article>
				<article className="card p-5"><span className="text-xs muted">TOTAL BANK DEBITS</span><p className="mt-2 text-2xl font-semibold">{loading?'—':money(summary?.totalDebited)}</p></article>
			</section>

			<section className="card mt-4 flex flex-wrap items-center justify-between gap-4 p-5" aria-label="Account details">
				<div><span className="account-kicker">ACCOUNT IDENTIFIER</span><p className="mt-2 font-mono text-lg">{loading?'—':summary?.account.accountIdentifier||'—'}</p><small className="muted">Internal BtradeCapital reference; this is not an external bank or payment-network account.</small></div>
				<div className="text-sm"><span className="muted">Account status</span><p className={`mt-1 font-semibold ${summary?.account.status==='ACTIVE'?'text-profit':'text-loss'}`}>{loading?'—':readable(summary?.account.status||'')}</p>{summary?.account.statusReason&&<small className="muted">{summary.account.statusReason}</small>}</div>
			</section>

			{summary?.accountRestricted&&<p className="mt-4 rounded-xl border border-loss/30 bg-loss/5 p-4 text-sm" role="status">Some Real account actions are restricted. Existing eligibility, withdrawal, and review controls remain in effect.</p>}

			<section className="mt-5 grid gap-4 xl:grid-cols-2">
				<div className="card p-5">
					<div className="flex items-start gap-3"><span className="rounded-xl bg-gold/10 p-2 text-gold"><Wallet size={19}/></span><div><h2 className="text-lg font-semibold">Fund BtradeCapital Bank</h2><p className="mt-1 text-sm muted">Move available funds from your Real wallet. Both ledgers update together.</p></div></div>
					<form className="mt-5 grid gap-4" onSubmit={event=>void submitFunding(event)}>
						<label className="account-label">Available wallet balance<input className="input mt-1" value={loading?'—':money(summary?.walletAvailable)} readOnly/></label>
						<label className="account-label">Amount (USD)<input className="input mt-1" type="number" min="0.01" max={summary?.walletAvailable} step="0.01" value={fundingAmount} onChange={event=>{setFundingAmount(event.target.value);setFundingKey('')}} required/></label>
						<div className="rounded-xl border border-white/10 p-4 text-sm"><b>Transfer review</b><p className="mt-2 muted">Wallet debit: {fundingAmount?money(fundingAmount):'—'}</p><p className="muted">Bank credit: {fundingAmount?money(fundingAmount):'—'}</p><p className="muted">Transfer fee: {money(0)}</p></div>
						<button className="btn min-h-11 bg-gold text-black" type="submit" disabled={!canFund||fundingBusy}>{fundingBusy?'Transferring…':'Confirm wallet-to-bank transfer'}</button>
					</form>
				</div>

				<div className="card p-5">
					<div className="flex items-start gap-3"><span className="rounded-xl bg-white/5 p-2"><ArrowLeftRight size={19}/></span><div><h2 className="text-lg font-semibold">Transfer to an BtradeCapital account</h2><p className="mt-1 text-sm muted">Verify the recipient before confirming. This transfers existing bank funds only.</p></div></div>
					<div className="mt-5 grid gap-3">
						<label className="account-label">Recipient BtradeCapital Bank account number<input className="input mt-1" value={recipientAccountIdentifier} onChange={event=>{setRecipientAccountIdentifier(event.target.value.toUpperCase());setRecipient(null);setTransferKey('')}} autoComplete="off" maxLength={24} placeholder="AVR-…"/></label>
						<button className="btn w-fit bg-white/5" type="button" onClick={()=>void lookupRecipient()} disabled={lookupBusy||recipientAccountIdentifier.trim().length<8}>{lookupBusy?'Verifying…':'Verify recipient'}</button>
						{recipient&&<form className="grid gap-3" onSubmit={event=>void submitTransfer(event)}>
							<div className="rounded-xl border border-profit/25 p-4 text-sm" role="status"><span className="muted">Verified recipient</span><p className="mt-1 font-semibold">{recipient.recipientName}</p><code className="text-xs muted">{recipient.accountIdentifier}</code></div>
							<label className="account-label">Available bank balance<input className="input mt-1" value={loading?'—':money(summary?.available)} readOnly/></label>
							<label className="account-label">Amount (USD)<input className="input mt-1" type="number" min="0.01" max={summary?.available} step="0.01" value={transferAmount} onChange={event=>{setTransferAmount(event.target.value);setTransferKey('')}} required/></label>
							<div className="rounded-xl border border-white/10 p-4 text-sm"><b>Transfer review</b><p className="mt-2 muted">Recipient: {recipient.recipientName}</p><p className="muted">Amount: {transferAmount?money(transferAmount):'—'}</p><p className="muted">Fee: {money(0)}</p></div>
							<button className="btn min-h-11 bg-gold text-black" type="submit" disabled={!canTransfer||transferBusy}>{transferBusy?'Sending…':'Confirm bank transfer'}</button>
						</form>}
					</div>
				</div>
				<div className="card p-5 xl:col-span-2">
					<div className="flex items-start gap-3"><span className="rounded-xl bg-white/5 p-2"><ShieldCheck size={19}/></span><div><h2 className="text-lg font-semibold">Financial disclosures</h2></div></div>
					<ul className="mt-4 grid gap-2 text-sm muted md:grid-cols-2">
						<li>Bank and wallet balances are separate, ledger-backed balances.</li>
						<li>BtradeCapital Bank transfers are internal and do not use external payment rails.</li>
						<li>Digital card funding is unavailable until verified delivery and an authorized provider are configured.</li>
						<li>Deposits and withdrawals follow their separate administrator-review workflows.</li>
					</ul>
					<div className="mt-5 flex flex-wrap gap-3"><Link href="/wallet" className="btn bg-white/5"><ArrowDownLeft size={15}/>Wallet & funding</Link><Link href="/cards" className="btn bg-white/5">Digital card management</Link></div>
				</div>
			</section>

			<section className="card mt-5 p-4 sm:p-5" aria-labelledby="bank-transactions-title">
				<div className="flex flex-wrap items-start justify-between gap-3"><div><span className="account-kicker">ACCOUNT ACTIVITY</span><h2 id="bank-transactions-title" className="mt-1 text-lg font-semibold">Transactions</h2><p className="mt-1 text-xs muted">Posted bank-ledger entries. Running balances appear with all history; wallet activity remains in Wallet.</p></div></div>
				<form className="bank-history-filters mt-4" onSubmit={applySearch}>
					<label className="account-label bank-history-search">Search<input className="input mt-1" aria-label="Search transaction history" placeholder="Reference or description" value={filterInputs.search} onChange={event=>updateFilter('search',event.target.value)} maxLength={100}/></label>
					<label className="account-label">Type<select className="input mt-1" value={filterInputs.type} onChange={event=>updateFilter('type',event.target.value)}><option value="ALL">All types</option><option value="CREDIT">Credit</option><option value="DEBIT">Debit</option></select></label>
					<label className="account-label">Status<select className="input mt-1" value={filterInputs.status} onChange={event=>updateFilter('status',event.target.value)}><option value="ALL">All statuses</option><option value="COMPLETED">Completed</option><option value="REVERSED">Reversed</option></select></label>
					<label className="account-label">From<input className="input mt-1" type="date" value={filterInputs.from} onChange={event=>updateFilter('from',event.target.value)}/></label>
					<label className="account-label">To<input className="input mt-1" type="date" value={filterInputs.to} onChange={event=>updateFilter('to',event.target.value)}/></label>
					<div className="bank-history-filter-actions"><button className="btn bg-gold text-black" type="submit">Apply</button><button className="btn bg-white/5" type="button" onClick={clearFilters}>Clear</button></div>
				</form>
				{loading&&!history?<p className="mt-5 muted" role="status">Loading transactions…</p>:error&&!history?<p className="bank-history-empty mt-5" role="status">Transaction history is unavailable. Try again to reload it.</p>:history?.transactions.length?<>
					<div className="bank-history-desktop mt-4 overflow-x-auto"><table className="w-full min-w-[940px] text-left text-sm"><thead><tr className="border-b border-white/10 text-xs muted"><th className="py-3 pr-4">Date & time</th><th className="py-3 pr-4">Type / category</th><th className="py-3 pr-4">Description / reference</th><th className="py-3 pr-4 text-right">Debit</th><th className="py-3 pr-4 text-right">Credit</th><th className="py-3 pr-4">Status</th><th className="py-3 text-right">Balance</th></tr></thead><tbody>{history.transactions.map(transaction=>{const entry=transaction.entries[0];return <tr key={transaction.id} className="border-b border-white/5 align-top"><td className="py-3 pr-4 whitespace-nowrap muted">{transactionDate(transaction.createdAt)}</td><td className="py-3 pr-4"><span className={`bank-direction ${entry?.type==='CREDIT'?'is-credit':'is-debit'}`}>{entry?readable(entry.type):'Ledger'}</span><span className="mt-1 block text-xs muted">{readable(transaction.category)}</span></td><td className="py-3 pr-4"><b className="block max-w-[25rem] break-words">{transaction.description}</b><span className="mt-1 block max-w-[25rem] break-all font-mono text-xs muted">{transaction.reference}</span></td><td className="py-3 pr-4 text-right tabular-nums">{entry?.type==='DEBIT'?money(entry.amount,entry.currency):'—'}</td><td className="py-3 pr-4 text-right tabular-nums text-profit">{entry?.type==='CREDIT'?money(entry.amount,entry.currency):'—'}</td><td className="py-3 pr-4"><span className={`bank-status bank-status--${transaction.status.toLowerCase()}`}>{readable(transaction.status)}</span></td><td className="py-3 text-right font-medium tabular-nums">{transaction.runningBalance===null?'—':money(transaction.runningBalance,history.currency)}</td></tr>})}</tbody></table></div>
					<div className="bank-history-mobile mt-3">{history.transactions.map(transaction=>{const entry=transaction.entries[0];return <article className="bank-history-mobile-row" key={transaction.id}><div className="bank-history-mobile-top"><span className={`bank-direction ${entry?.type==='CREDIT'?'is-credit':'is-debit'}`}>{entry?readable(entry.type):'Ledger'}</span><span className={`bank-status bank-status--${transaction.status.toLowerCase()}`}>{readable(transaction.status)}</span></div><b className="bank-history-description">{transaction.description}</b><span className="bank-history-category">{readable(transaction.category)}</span><code>{transaction.reference}</code><time dateTime={transaction.createdAt}>{transactionDate(transaction.createdAt)}</time><dl><div><dt>Debit</dt><dd>{entry?.type==='DEBIT'?money(entry.amount,entry.currency):'—'}</dd></div><div><dt>Credit</dt><dd>{entry?.type==='CREDIT'?money(entry.amount,entry.currency):'—'}</dd></div><div><dt>Balance</dt><dd>{transaction.runningBalance===null?'—':money(transaction.runningBalance,history.currency)}</dd></div></dl></article>})}</div>
				</>:<div className="bank-history-empty mt-5" role="status"><b>{filters.search||filters.type!=='ALL'||filters.status!=='ALL'||filters.from||filters.to?'No matching transactions':'No transactions yet'}</b><p>{filters.search||filters.type!=='ALL'||filters.status!=='ALL'||filters.from||filters.to?'Try changing the search or filters.':'Posted bank-ledger activity will appear here.'}</p>{(filters.search||filters.type!=='ALL'||filters.status!=='ALL'||filters.from||filters.to)&&<button className="btn bg-white/5" type="button" onClick={clearFilters}>Clear filters</button>}</div>}
				<div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm"><span className="muted">{history?`${history.totalCount} transactions · page ${history.page} of ${history.pageCount}`:' '}</span><div className="flex gap-2"><button className="btn bg-white/5" type="button" disabled={!history||page<=1||loading} onClick={()=>setPage(value=>Math.max(1,value-1))}>Previous</button><button className="btn bg-white/5" type="button" disabled={!history||page>=history.pageCount||loading} onClick={()=>setPage(value=>value+1)}>Next</button></div></div>
			</section>
		</main>
	</div>;
}
