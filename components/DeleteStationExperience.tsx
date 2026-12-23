'use client';

import {useCallback,useEffect,useMemo,useState} from 'react';
import {Activity,ArrowLeft,ArrowRight,RefreshCw,RotateCcw,Search} from 'lucide-react';
import Nav from '@/components/Nav';
import type {ActivityCategory,ActivityRecord} from '@/lib/activity';

type ActivityData={items:ActivityRecord[];total:number;hasMore:boolean};
type ActivityResponse={data:ActivityData;categoryLabel:string;accountMode:'DEMO'|'REAL'};
const categories:ActivityCategory[]=['all','trade','personal-trade','investment','deposit','withdrawal','order','position','account','security','login-history'];
const categoryLabels:Record<ActivityCategory,string>={
	all:'All types',trade:'Trades','personal-trade':'Personal trades',investment:'Investments',
	deposit:'Deposits',withdrawal:'Withdrawals',order:'Orders',position:'Positions',
	account:'Account activity',security:'Security','login-history':'Login history',
};

export default function DeleteStationExperience(){
	const [data,setData]=useState<ActivityResponse|null>(null);
	const [category,setCategory]=useState<ActivityCategory>('all');
	const [search,setSearch]=useState('');
	const [dateFrom,setDateFrom]=useState('');
	const [dateTo,setDateTo]=useState('');
	const [offset,setOffset]=useState(0);
	const [selected,setSelected]=useState<Set<string>>(new Set());
	const [loading,setLoading]=useState(true);
	const [busy,setBusy]=useState(false);
	const [error,setError]=useState('');
	const [notice,setNotice]=useState('');

	const load=useCallback(async(requestedOffset=0)=>{
		setLoading(true);
		setError('');
		try{
			const params=new URLSearchParams({state:'hidden',category,limit:'25',offset:String(requestedOffset)});
			if(search.trim())params.set('search',search.trim());
			if(dateFrom)params.set('hiddenFrom',new Date(`${dateFrom}T00:00:00`).toISOString());
			if(dateTo)params.set('hiddenTo',new Date(`${dateTo}T23:59:59.999`).toISOString());
			const response=await fetch(`/api/activity?${params}`,{cache:'no-store'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to load Delete Station.');
			setData(result as ActivityResponse);
			setSelected(new Set());
			setOffset(requestedOffset);
		}catch(exception){
			setError(exception instanceof Error?exception.message:'Unable to load Delete Station.');
		}finally{
			setLoading(false);
		}
	},[category,dateFrom,dateTo,search]);

	useEffect(()=>{
		const timer=window.setTimeout(()=>void load(0),180);
		return()=>window.clearTimeout(timer);
	},[load]);

	const recordKey=(item:ActivityRecord)=>`${item.source}:${item.id}`;
	const selectedItems=useMemo(()=>data?.data.items.filter(item=>selected.has(recordKey(item)))||[],[data,selected]);

	function toggle(item:ActivityRecord){
		const key=recordKey(item);
		setSelected(current=>{
			const next=new Set(current);
			if(next.has(key))next.delete(key);
			else next.add(key);
			return next;
		});
	}

	async function restore(items:ActivityRecord[]){
		if(!items.length||busy)return;
		setBusy(true);
		setError('');
		setNotice('');
		try{
			const response=await fetch('/api/activity/manage',{
				method:'POST',
				headers:{'content-type':'application/json'},
				body:JSON.stringify({action:'restore',items:items.map(item=>({source:item.source,id:item.id}))}),
			});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to restore history.');
			const failures=(result.results||[]).filter((item:{eligible:boolean})=>!item.eligible).length;
			setNotice(`${result.affected} item${result.affected===1?'':'s'} restored to account history.${failures?` ${failures} item${failures===1?' was':'s were'} unavailable and unchanged.`:''}`);
			await load(offset);
		}catch(exception){
			setError(exception instanceof Error?exception.message:'Unable to restore history.');
		}finally{
			setBusy(false);
		}
	}

	return <><Nav/><main className="account-page delete-station-page">
		<header className="account-heading">
			<div><span className="account-kicker">ACCOUNT · HISTORY VISIBILITY</span><h1>Delete Station</h1><p>Review hidden activity and restore items.</p></div>
			<button className="icon-action" type="button" aria-label="Refresh Delete Station" onClick={()=>void load(offset)} disabled={loading}><RefreshCw size={15}/></button>
		</header>
		<section className="account-panel card p-4 sm:p-5" aria-labelledby="delete-station-heading">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div><h2 id="delete-station-heading" className="font-semibold">Recently removed</h2><p className="mt-1 text-sm muted">{data?`${data.data.total} hidden ${data.data.total===1?'item':'items'}`:'Your private history visibility changes'}</p></div>
				<button type="button" className="button-secondary" disabled={!selectedItems.length||busy} onClick={()=>void restore(selectedItems)}><RotateCcw size={14}/>Restore selected{selectedItems.length?` (${selectedItems.length})`:''}</button>
			</div>
			<div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(220px,1fr)_190px_160px_160px]">
				<label className="relative"><Search size={15} className="absolute left-3 top-3.5 muted" aria-hidden="true"/><input className="input pl-9" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Search title, asset or reference" aria-label="Search deleted history" maxLength={120}/></label>
				<label><span className="sr-only">Filter by history type</span><select className="input" value={category} onChange={event=>setCategory(event.target.value as ActivityCategory)}>{categories.map(value=><option key={value} value={value}>{categoryLabels[value]}</option>)}</select></label>
				<label><span className="sr-only">Deleted from date</span><input className="input" type="date" value={dateFrom} onChange={event=>setDateFrom(event.target.value)} aria-label="Deleted from date"/></label>
				<label><span className="sr-only">Deleted to date</span><input className="input" type="date" value={dateTo} onChange={event=>setDateTo(event.target.value)} aria-label="Deleted to date"/></label>
			</div>
			{error&&<p className="mt-3 text-sm text-loss" role="alert">{error}</p>}
			{notice&&<p className="mt-3 text-sm text-profit" role="status">{notice}</p>}
			{loading&&!data?<div className="account-empty mt-4" role="status">Loading your deleted history…</div>:data?.data.items.length?<div className="mt-4 overflow-hidden rounded-md border border-white/10">
				<div className="hidden grid-cols-[36px_minmax(0,1.3fr)_minmax(150px,1fr)_minmax(150px,1fr)_auto] gap-3 border-b border-white/10 bg-white/[.03] px-4 py-3 text-[10px] font-semibold uppercase tracking-[.12em] muted lg:grid"><span>Select</span><span>History item</span><span>Original location</span><span>Date removed</span><span>Action</span></div>
				{data.data.items.map(item=><article key={recordKey(item)} className="grid gap-3 border-b border-white/10 p-4 last:border-b-0 lg:grid-cols-[36px_minmax(0,1.3fr)_minmax(150px,1fr)_minmax(150px,1fr)_auto] lg:items-center">
					<label className="flex min-h-8 items-center gap-2 text-xs muted lg:justify-center"><input type="checkbox" checked={selected.has(recordKey(item))} onChange={()=>toggle(item)} aria-label={`Select ${item.action}`}/><span className="lg:hidden">Select item</span></label>
					<div className="min-w-0"><span className="status-pill">{item.sourceLabel}</span><h3 className="mt-2 break-words font-semibold">{item.action} · {item.asset}</h3><p className="mt-1 break-all text-xs muted">{item.id}</p><p className="mt-1 text-sm">{item.side?`${item.side} · `:''}{item.amount} · {item.status}</p></div>
					<div className="min-w-0"><p className="text-sm">{categoryLabels[item.category]||item.sourceLabel}</p><a className="mt-1 inline-flex items-center gap-1 text-xs gold underline" href={item.link}>Open original section <ArrowRight size={12}/></a></div>
					<time className="text-sm muted" dateTime={item.hiddenAt||item.timestamp}>{item.hiddenAt?new Date(item.hiddenAt).toLocaleString():'Removal time unavailable'}</time>
					<button type="button" className="button-secondary min-h-10" disabled={busy} onClick={()=>void restore([item])}><RotateCcw size={14}/>Restore</button>
				</article>)}
			</div>:<div className="account-empty mt-4 rounded-md border border-dashed border-white/10"><Activity size={22} aria-hidden="true"/><p className="mt-2">{data?.data.total?'No deleted history matches these filters.':'Nothing in your Delete Station.'}</p></div>}
			{data&&<div className="mt-4 flex flex-wrap items-center justify-between gap-3"><span className="text-xs muted">Page {Math.floor(offset/25)+1} · {data.data.total} items</span><div className="flex gap-2"><button type="button" className="button-secondary" onClick={()=>void load(Math.max(0,offset-25))} disabled={loading||offset===0}><ArrowLeft size={13}/>Previous</button><button type="button" className="button-secondary" onClick={()=>void load(offset+25)} disabled={loading||!data.data.hasMore}>Next<ArrowRight size={13}/></button></div></div>}
		</section>
	</main></>;
}
