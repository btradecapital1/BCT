'use client';

import {useEffect,useState} from 'react';
import Link from 'next/link';
import {useParams} from 'next/navigation';
import {useSession} from 'next-auth/react';
import {ArrowLeft,Clock3,FileClock,ShieldCheck} from 'lucide-react';
import Nav from '@/components/Nav';
import StatusNotice from '@/components/StatusNotice';
import DisplayCurrencyPanel from '@/components/DisplayCurrencyPanel';
import ReceiptGenerator,{type ReceiptData} from '@/components/ReceiptGenerator';
import {formatUsd} from '@/lib/currency-format';
import {getFundingStatusNotice} from '@/lib/funding-status-notice';

type FundingTransaction={
	id:string;
	aureviaExchangeId:string|null;
	accountMode:'DEMO'|'REAL';
	type:'DEPOSIT'|'WITHDRAWAL';
	amount:string|number;
	creditedAmount:string|number|null;
	creditedCurrency:string|null;
	feeAmount:string|number|null;
	feePercent:string|number|null;
	currency:string;
	status:string;
	reviewReason:string|null;
	method:string;
	createdAt:string;
	updatedAt:string;
	settledAt:string|null;
	settlementReference:string|null;
	processingReference:string|null;
	transactionReference:string|null;
	referenceInfo:string|null;
		senderInfo:string|null;
		destinationInfo:string|null;
	note:string|null;
	reviewedAt:string|null;
	network:string|null;
	withdrawalDestination:{nickname:string;maskedLabel:string}|null;
	hasEvidence:boolean;
};
type Detail={transaction:FundingTransaction;history:Array<{action:string;createdAt:string;actor?:{name?:string|null;role:string}|null}>};

const labels:Record<string,string>={PENDING:'Pending',PENDING_REVIEW:'Pending review',PROCESSING:'Processing',APPROVED:'Approved',COMPLETED:'Completed',FAILED:'Failed',REVERSED:'Reversed',REJECTED:'Rejected',CANCELLED:'Cancelled'};
const formatDate=(value?:string|null)=>value?new Date(value).toLocaleString():'Not recorded';
const formatAmount=(value:string|number,currency:string)=>currency.toUpperCase()==='USD'?formatUsd(value):`${Number(value).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:8})} ${currency}`;
const receiptStatus=(status:string):ReceiptData['status']|null=>{
	switch(status){
		case 'PENDING':case 'PENDING_REVIEW':case 'PROCESSING':case 'APPROVED':case 'COMPLETED':case 'REJECTED':case 'CANCELLED':case 'FAILED':case 'REVERSED':return status;
		default:return null;
	}
};

export default function TransactionDetailPage(){
	const {id}=useParams<{id:string}>();
	const {data:session}=useSession();
	const [data,setData]=useState<Detail|null>(null);
	const [error,setError]=useState('');
	useEffect(()=>{
		let active=true;
		const load=async()=>{try{const response=await fetch(`/api/funding/${encodeURIComponent(id)}`,{cache:'no-store'});const result=await response.json();if(!response.ok)throw new Error(result.error||'Unable to load transaction.');if(active)setData(result);if(active)setError('')}catch(exception){if(active)setError(exception instanceof Error?exception.message:'Unable to load transaction.')}};
		setData(null);setError('');void load();
		const refresh=()=>{if(document.visibilityState==='visible')void load()};
		const timer=window.setInterval(refresh,5_000);
		window.addEventListener('focus',refresh);
		document.addEventListener('visibilitychange',refresh);
		return()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh)};
	},[id,session?.user?.accountMode]);
	const transaction=data?.transaction;
	const status=transaction?receiptStatus(transaction.status):null;
	const statusNotice=transaction?getFundingStatusNotice(transaction.type,transaction.status):null;
	const displayValues=transaction?.currency?.toUpperCase()==='USD'?[{label:'Amount requested',amount:String(transaction.amount)},...(transaction.feeAmount!==null&&transaction.feeAmount!==undefined?[{label:`${transaction.type==='DEPOSIT'?'Deposit':'Withdrawal'} fee (${transaction.feePercent??10}%)`,amount:String(transaction.feeAmount)}]:[]),...(transaction.creditedAmount!==null&&transaction.creditedAmount!==undefined?[{label:transaction.type==='DEPOSIT'?'Amount credited':'Estimated payout amount',amount:String(transaction.creditedAmount)}]:[])]:[];
	return <><Nav/><main className="account-page">
		<Link href="/wallet" className="text-link"><ArrowLeft size={15}/> Back to wallet</Link>
		{error?<section className="account-panel card mt-4 p-5"><p className="text-loss" role="alert">{error}</p></section>:!transaction?<section className="account-panel card mt-4 p-5" role="status">Loading transaction details…</section>:<>
			<header className="account-heading mt-5"><div><span className="account-kicker">{transaction.accountMode} ACCOUNT · Transaction detail</span><h1>{transaction.type==='DEPOSIT'?'Deposit':'Withdrawal'} request</h1><p>Internal request reference <span className="font-mono">{transaction.id}</span></p></div><span className="status-pill">{labels[transaction.status]||transaction.status}</span></header>
			{statusNotice&&<StatusNotice {...statusNotice}/>}
			<DisplayCurrencyPanel values={displayValues}/>
			{status?<section className="mt-5" aria-label="Printable transaction receipt"><ReceiptGenerator receipt={{
				id:transaction.id,
				reference:transaction.settlementReference||transaction.id,
				status,
				type:transaction.type,
				accountMode:transaction.accountMode,
				simulated:transaction.accountMode==='DEMO',
				createdAt:transaction.createdAt,
				reviewedAt:transaction.reviewedAt,
				completedAt:transaction.settledAt,
				accountReference:`USER:${session?.user?.id||'account'}:${transaction.accountMode}:${transaction.currency}`,
								externalReference:transaction.transactionReference,
								network:transaction.network,
								referenceInfo:transaction.referenceInfo,
								senderInfo:transaction.senderInfo,
								destinationInfo:transaction.destinationInfo,
				processingReference:transaction.processingReference,
				aureviaExchangeId:transaction.aureviaExchangeId,
				name:session?.user?.name||'',
				email:session?.user?.email||'',
				amount:transaction.amount,
				currency:transaction.currency,
				creditedAmount:transaction.creditedAmount??undefined,
				creditedCurrency:transaction.creditedCurrency,
				fee:transaction.feeAmount??undefined,
				feeTreatment:transaction.feeAmount!==null?'DEDUCTED':undefined,
				method:transaction.method,
				recipientName:transaction.withdrawalDestination?.nickname,
				recipientNumber:transaction.withdrawalDestination?.maskedLabel,
				purpose:transaction.note,
			}}/></section>:<div className="account-callout mt-4" role="status">A receipt is not available for this transaction status. The authenticated transaction record remains available below.</div>}
			<div className="account-content-grid">
				<section className="account-panel card p-5"><div className="account-panel-title"><div><h2>Request details</h2><p className="account-panel-subtitle">This request is recorded in BtradeCapital’s internal ledger workflow. Destination details are shown only in masked form; user-submitted payment evidence is not independently verified.</p></div><FileClock size={18} className="gold" aria-hidden="true"/></div><p className="account-panel-subtitle">{transaction.type==='WITHDRAWAL'?'BtradeCapital does not initiate bank transfers. An authorized administrator records payout confirmation after the manual transfer.':'BtradeCapital does not automatically verify blockchain settlement.'}</p><dl className="transaction-detail-grid"><Detail label="Amount requested" value={formatAmount(transaction.amount,transaction.currency)}/>{transaction.feeAmount!==null&&transaction.feeAmount!==undefined&&<Detail label={`${transaction.type==='DEPOSIT'?'Deposit':'Withdrawal'} fee (${transaction.feePercent??10}%)`} value={formatAmount(transaction.feeAmount,transaction.currency)}/ >}{transaction.creditedAmount!==null&&transaction.creditedAmount!==undefined&&<Detail label={transaction.type==='DEPOSIT'?'Ledger amount credited':'Estimated payout amount'} value={formatAmount(transaction.creditedAmount,transaction.creditedCurrency||transaction.currency)}/>}<Detail label="Operation" value={transaction.method}/><Detail label="Submitted" value={formatDate(transaction.createdAt)}/><Detail label="Last updated" value={formatDate(transaction.updatedAt)}/>{transaction.type==='WITHDRAWAL'&&transaction.status==='COMPLETED'&&transaction.processingReference&&<Detail label="External payout reference" value={transaction.processingReference}/>}<Detail label={transaction.network==='BITCOIN_MAINNET'?'Legacy Bitcoin TXID':'Legacy user-submitted reference'} value={transaction.transactionReference||(transaction.network==='BITCOIN_MAINNET'?'Not provided':transaction.referenceInfo||'Not provided')}/>{transaction.network==='BITCOIN_MAINNET'&&<><Detail label="Legacy network metadata" value="Bitcoin mainnet (BTC)"/><Detail label="Legacy reported date/time" value={transaction.referenceInfo||'Not provided'}/><Detail label="Legacy sender details · unverified" value={transaction.senderInfo||'Not provided'}/><Detail label="Legacy destination snapshot · unverified" value={transaction.destinationInfo||'Unavailable'}/></>}{transaction.note&&<Detail label="Your note" value={transaction.note}/>}</dl>{transaction.reviewReason&&<p className="mt-4 rounded-lg border border-loss/20 p-3 text-sm text-loss"><b>Review result:</b> {transaction.reviewReason}</p>}</section>
				<aside className="account-panel card p-5"><div className="account-panel-title"><div><h2>Review status</h2><p className="account-panel-subtitle">{transaction.status==='COMPLETED'&&transaction.type==='WITHDRAWAL'?'An administrator confirmed the manual external payout and posted the corresponding internal ledger debit.':transaction.status==='COMPLETED'?'The internal ledger credit was posted after administrator review; this does not confirm external blockchain settlement.':transaction.status==='APPROVED'&&transaction.type==='WITHDRAWAL'?'The administrator approved this request. Funds remain reserved; no ledger debit or external payout is recorded yet.':transaction.status==='APPROVED'?'The administrator approved this deposit and posted the internal ledger credit.':transaction.status==='REJECTED'?'The request was rejected; no deposit credit was posted and any withdrawal reservation was released.':'This request awaits administrator review; no ledger amount has been posted.'}</p></div><ShieldCheck size={18} className="gold" aria-hidden="true"/></div><dl className="space-y-4"><Detail label="Reviewed" value={formatDate(transaction.reviewedAt)}/><Detail label="Attachment" value={transaction.hasEvidence?'User-submitted information for administrator review; not independently verified.':'None'}/></dl><p className="mt-5 text-xs leading-5 muted">Deposits are credited only after administrator review. Withdrawals are completed only after an administrator records the external payout reference and corresponding internal ledger debit.</p></aside>
		</div>
		<section className="account-panel card mt-4 p-5"><div className="account-panel-title"><div><h2>Status history</h2></div><Clock3 size={18} className="gold" aria-hidden="true"/></div>{data.history.length?<ol className="activity-list">{data.history.map((entry,index)=><li className="activity-row" key={`${entry.action}-${entry.createdAt}-${index}`}><span className="activity-type">{entry.action.replaceAll('_',' ')}</span><span className="activity-reference">{formatDate(entry.createdAt)}</span><span className="muted">{entry.actor?.role==='ADMIN'?entry.actor.name||'Administrator':'You'}</span></li>)}</ol>:<p className="account-empty">Submitted {formatDate(transaction.createdAt)} · awaiting review.</p>}</section>
		</>}
	</main></>;
}

function Detail({label,value}:{label:string;value:string}){return <div><dt className="muted text-xs">{label}</dt><dd className="mt-1 break-words text-sm">{value}</dd></div>}
