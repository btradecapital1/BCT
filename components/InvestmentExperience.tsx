'use client';

import {FormEvent,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import Link from 'next/link';
import {useSession} from 'next-auth/react';
import {ArrowUpRight,RefreshCw} from 'lucide-react';
import Nav from '@/components/Nav';
import AureviaLoading from '@/components/AureviaLoading';
import DemoAccountControls from '@/components/DemoAccountControls';
import {InvestmentCompletionCard,InvestmentProgressCard} from '@/components/InvestmentProgressCard';
import {useLocale} from '@/lib/i18n-context';
import {useDisplayCurrency} from '@/lib/display-currency-context';
import {filterInvestmentActivity,type InvestmentActivitySort,type InvestmentActivityStatus} from '@/lib/investment-display';

type Opportunity={id:string;title:string;category:string;description:string;assetSymbol:string|null;minimumAmount:string;maximumAmount:string|null;targetReturnPercent:string|null;durationDays:number;startsAt:string|null;maturesAt:string|null;riskLevel:string;status:string;demoEligible:boolean;realEligible:boolean;targetPrice:string|null;stopPrice:string|null};
type Request={id:string;opportunityId:string;accountMode:'DEMO'|'REAL';amount:string;status:string;requestedAt:string;activatedAt:string|null;maturesAt:string|null;settlementReference:string|null;simulatedPayout:string|null;displayTargetPayout:string|null;durationDays:number;opportunity:{title:string;category:string;riskLevel:string;targetReturnPercent:string|null;durationDays:number}};
type Payload={accountMode:'DEMO'|'REAL';availableBalance:string;startingBalance:string;opportunities:Opportunity[];requests:Request[]};

const expiredSessionMessage='Your sign-in session has expired. Sign in again to continue.';
function statusText(value:string){return value.replaceAll('_',' ');}
function dateText(value:string|null,notSet:string){return value?new Date(value).toLocaleDateString():notSet;}

export default function InvestmentExperience(){
 const {data:session,status:sessionStatus,update:refreshSession}=useSession();
 const {translate}=useLocale();
 const {formatUsd:formatDisplayUsd}=useDisplayCurrency();
 const amount=(value:string|number|null|undefined,notSet:string)=>value===null||value===undefined?notSet:formatDisplayUsd(value);
 const [data,setData]=useState<Payload|null>(null);
 const [amounts,setAmounts]=useState<Record<string,string>>({});
 const [search,setSearch]=useState('');
 const [category,setCategory]=useState('ALL');
 const [activitySearch,setActivitySearch]=useState('');
 const [activityStatus,setActivityStatus]=useState<InvestmentActivityStatus>('ALL');
 const [activitySort,setActivitySort]=useState<InvestmentActivitySort>('NEWEST');
 const [confirmOpportunityId,setConfirmOpportunityId]=useState('');
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState('');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const latestRequest=useRef(0);

 const load=useCallback(async(showLoading=false)=>{
  const requestId=++latestRequest.current;
  if(showLoading)setLoading(true);
  try{
   const fetchInvestments=()=>fetch('/api/investments',{cache:'no-store'});
   let response=await fetchInvestments();
   if(response.status===401){
    let refreshedSession;
    try{refreshedSession=await refreshSession();}catch{throw new Error(expiredSessionMessage);}
    if(!refreshedSession?.user?.id)throw new Error(expiredSessionMessage);
    response=await fetchInvestments();
   }
   if(response.status===401)throw new Error(expiredSessionMessage);
   const result=await response.json();
   if(!response.ok)throw new Error(result.error||translate('unableToLoadInvestments'));
   if(requestId===latestRequest.current){setData(result);setError('');}
  }catch(exception){if(requestId===latestRequest.current){if(exception instanceof Error&&exception.message===expiredSessionMessage)setData(null);setError(exception instanceof Error?exception.message:translate('unableToLoadInvestments'));}}
  finally{if(requestId===latestRequest.current)setLoading(false);}
 },[refreshSession,translate]);
 const categories=useMemo(()=>[...new Set(data?.opportunities.map(item=>item.category)||[])].sort(),[data?.opportunities]);
 const visibleOpportunities=useMemo(()=>{
  const query=search.trim().toLowerCase();
  return (data?.opportunities||[]).filter(item=>(category==='ALL'||item.category===category)&&(!query||`${item.title} ${item.category} ${item.description} ${item.assetSymbol||''}`.toLowerCase().includes(query)));
 },[category,data?.opportunities,search]);
 const visibleRequests=useMemo(()=>filterInvestmentActivity(data?.requests||[],{query:activitySearch,status:activityStatus,sort:activitySort}),[activitySearch,activitySort,activityStatus,data?.requests]);
 const activeRequestCount=data?.requests.filter(item=>['ACTIVE','APPROVED','PAUSED'].includes(item.status)).length||0;
 const reviewRequestCount=data?.requests.filter(item=>item.status==='PENDING_APPROVAL').length||0;
 const settledRequestCount=data?.requests.filter(item=>item.status==='SETTLED').length||0;
 const allocatedAmount=data?.requests.filter(item=>['PENDING_APPROVAL','APPROVED','ACTIVE','PAUSED','COMPLETED'].includes(item.status)).reduce((total,item)=>total+Number(item.amount),0)||0;
 useEffect(()=>{
  if(sessionStatus==='loading')return;
  if(sessionStatus!=='authenticated'){
   setLoading(false);
   setError('Please sign in again to access investment opportunities.');
   return;
  }
  setData(null);setAmounts({});setConfirmOpportunityId('');setError('');setNotice('');
  void load(true);
  const refreshWhenActive=()=>{if(document.visibilityState==='visible')void load();};
  const timer=window.setInterval(refreshWhenActive,30_000);
  window.addEventListener('focus',refreshWhenActive);
  document.addEventListener('visibilitychange',refreshWhenActive);
  return ()=>{window.clearInterval(timer);window.removeEventListener('focus',refreshWhenActive);document.removeEventListener('visibilitychange',refreshWhenActive);};
 },[load,session?.user?.accountMode,sessionStatus]);

 function reviewAllocation(event:FormEvent<HTMLFormElement>,opportunity:Opportunity){
  event.preventDefault();if(busy)return;
  const value=Number(amounts[opportunity.id]);
  if(!Number.isFinite(value)||value<=0){setError(translate('validInvestmentAmount'));return;}
  if(value<Number(opportunity.minimumAmount)||opportunity.maximumAmount&&value>Number(opportunity.maximumAmount)){setError('Enter an amount within this opportunity’s configured limits.');return;}
  if(data&&value>Number(data.availableBalance)){setError('The allocation cannot exceed your available account balance.');return;}
  setConfirmOpportunityId(opportunity.id);setError('');setNotice('');
 }

 async function confirmAllocation(opportunity:Opportunity){
  if(busy)return;
  const value=Number(amounts[opportunity.id]);
  if(!Number.isFinite(value)||value<=0){setError(translate('validInvestmentAmount'));return;}
  setBusy(opportunity.id);setError('');setNotice('');
  try{
   const response=await fetch('/api/investments',{method:'POST',headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({opportunityId:opportunity.id,amount:value})});
   const result=await response.json();
   if(!response.ok)throw new Error(result.error||translate('unableToSubmitInvestment'));
   if(data){
    const submitted:Request={id:result.id,opportunityId:opportunity.id,accountMode:result.accountMode||data.accountMode,amount:result.amount||String(value),status:result.status,requestedAt:result.requestedAt||new Date().toISOString(),activatedAt:result.activatedAt||null,maturesAt:result.maturesAt||null,settlementReference:result.settlementReference||null,simulatedPayout:result.simulatedPayout||null,displayTargetPayout:null,durationDays:result.durationDays||opportunity.durationDays,opportunity:{title:opportunity.title,category:opportunity.category,riskLevel:opportunity.riskLevel,targetReturnPercent:opportunity.targetReturnPercent,durationDays:opportunity.durationDays}};
    setData(current=>current?{...current,requests:[submitted,...current.requests.filter(item=>item.id!==submitted.id)]}:current);
   }
   setNotice(`${data?.accountMode||'Account'} investment request recorded.`);
   setAmounts(current=>({...current,[opportunity.id]:''}));
   setConfirmOpportunityId('');
   await load();
  }catch(exception){setError(exception instanceof Error?exception.message:translate('unableToSubmitInvestment'));}
  finally{setBusy('');}
 }

 function reinvestPrincipal(request:Request){
  if(!data)return;
  const opportunity=data.opportunities.find(item=>item.id===request.opportunityId);
  if(!opportunity){setNotice('This opportunity is no longer available. Choose another currently available opportunity.');return;}
  const returnedPrincipal=Number(request.simulatedPayout??request.amount);
  const available=Number(data.availableBalance);
  if(!Number.isFinite(returnedPrincipal)||returnedPrincipal<=0||!Number.isFinite(available)||available<=0){setError('No available returned principal can be selected for reinvestment.');return;}
  const allocation=Math.min(returnedPrincipal,available,opportunity.maximumAmount?Number(opportunity.maximumAmount):available);
  if(allocation<Number(opportunity.minimumAmount)){setError('The available returned principal is below this opportunity’s minimum allocation.');return;}
  setError('');
  setAmounts(current=>({...current,[opportunity.id]:allocation.toFixed(2)}));
  setNotice(`${amount(allocation,translate('investmentNotSet'))} of the returned payout selected for reinvestment. It may include previously settled earnings; review and confirm the new allocation separately.`);
  document.getElementById('opportunities')?.scrollIntoView({behavior:'smooth',block:'start'});
 }

 return <><Nav/><main className="account-page investment-page">
  <header className="account-heading investment-page-heading"><div><span className="account-kicker">{translate('investmentsKicker')}</span><h1>{translate('investmentsTitle')}</h1></div><span className={`status-pill ${data?.accountMode==='REAL'?'mode-real':'mode-demo'}`}>{data?translate('portfolioAccount',{mode:data.accountMode}):translate('investmentLoadingAccount')}</span></header>
  {notice&&<p className="mb-3 text-sm text-profit" role="status">{notice}</p>}{error&&<div className="account-callout mb-3" role="alert"><span>{error}</span>{error===expiredSessionMessage?<Link className="text-link" href="/login?callbackUrl=%2Finvestments">Sign in</Link>:<button type="button" className="text-link" onClick={()=>void load(true)}><RefreshCw size={14}/> Retry</button>}</div>}
  {data&&<section className="investment-overview-grid" aria-label="Investment account overview">
   <article><span>Available cash</span><b>{formatDisplayUsd(data.availableBalance)}</b></article>
   <article><span>Allocated</span><b>{formatDisplayUsd(allocatedAmount)}</b></article>
   <article><span>Opportunities</span><b>{data.opportunities.length.toLocaleString()}</b></article>
   <article><span>In progress</span><b>{activeRequestCount.toLocaleString()}</b></article>
  </section>}
  {data?.accountMode==='DEMO'&&<DemoAccountControls startingBalance={data.startingBalance} onReset={()=>load(true)}/>}
  <section id="opportunities" className="account-panel card p-5"><div className="account-panel-title"><div><h2>{translate('availableOpportunities')}</h2></div>{data&&<span className="muted text-sm">{translate('availableCashLabel')} {amount(data.availableBalance,translate('investmentNotSet'))}</span>}</div>
   {data&&data.opportunities.length>0&&<div className="investment-opportunity-filters"><label className="account-label">Search opportunities<input className="input" type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Name, category or asset"/></label><label className="account-label">Category<select className="input" value={category} onChange={event=>setCategory(event.target.value)}><option value="ALL">All categories</option>{categories.map(item=><option key={item}>{item}</option>)}</select></label></div>}
   {loading&&!data?<AureviaLoading variant="inline" label={translate('loadingOpportunities')} className="account-empty"/>:data?.opportunities.length&&visibleOpportunities.length?<div className="mt-4 grid gap-4 lg:grid-cols-2">{visibleOpportunities.map(opportunity=>{
    const value=Number(amounts[opportunity.id]||0);const target=opportunity.targetReturnPercent===null?null:value*(1+Number(opportunity.targetReturnPercent)/100);
    return <article className="investment-opportunity" key={opportunity.id}>
     <div className="flex flex-wrap items-start justify-between gap-3"><div><span className="account-kicker">{opportunity.category}{opportunity.assetSymbol?` · ${opportunity.assetSymbol}`:''}</span><h3>{opportunity.title}</h3></div><span className="status-pill">{opportunity.riskLevel.replaceAll('_',' ')}</span></div>
     {opportunity.description&&<details className="investment-opportunity-details"><summary>Details</summary><p className="investment-description">{opportunity.description}</p></details>}
     <dl className="investment-terms"><div><dt>{translate('minimum')}</dt><dd>{amount(opportunity.minimumAmount,translate('investmentNotSet'))}</dd></div><div><dt>{translate('maximum')}</dt><dd>{amount(opportunity.maximumAmount,translate('investmentNotSet'))}</dd></div><div><dt>{translate('duration')}</dt><dd>{translate('durationDays',{days:opportunity.durationDays})}</dd></div><div><dt>{translate('start')}</dt><dd>{dateText(opportunity.startsAt,translate('setOnActivation'))}</dd></div><div><dt>{translate('maturity')}</dt><dd>{dateText(opportunity.maturesAt,translate('setOnActivation'))}</dd></div><div><dt>{translate('targetReturn')}</dt><dd>{opportunity.targetReturnPercent===null?translate('notSpecified'):translate('targetPercent',{percent:Number(opportunity.targetReturnPercent).toFixed(2)})}</dd></div></dl>
     {(opportunity.targetPrice||opportunity.stopPrice)&&<p className="investment-levels">{translate('referenceLevels')}: {translate('targetReturn')} {amount(opportunity.targetPrice,translate('investmentNotSet'))} · {translate('stopPrice')} {amount(opportunity.stopPrice,translate('investmentNotSet'))}</p>}
     <form className="investment-request-form" onSubmit={event=>reviewAllocation(event,opportunity)}><label className="account-label">{translate('amountUsd')}<input className="input" inputMode="decimal" type="number" min={Number(opportunity.minimumAmount)} max={opportunity.maximumAmount?Number(opportunity.maximumAmount):undefined} step="0.01" required value={amounts[opportunity.id]||''} onChange={event=>{setConfirmOpportunityId('');setAmounts(current=>({...current,[opportunity.id]:event.target.value}));}}/></label><div className="investment-projection"><span>{translate('illustrativeTarget')}</span><b>{target===null?translate('unavailableTarget'):amount(target,translate('unavailableTarget'))}</b><small>{translate('projectionOnly')}</small></div><button className="btn bg-gold text-black" disabled={busy===opportunity.id||!data}>{busy===opportunity.id?translate('submitting'):'Review allocation'} <ArrowUpRight size={15}/></button><button type="button" className="text-link" onClick={()=>setAmounts(current=>({...current,[opportunity.id]:String(Math.min(Number(data?.availableBalance||0),opportunity.maximumAmount?Number(opportunity.maximumAmount):Number(data?.availableBalance||0)).toFixed(2))}))} disabled={!data||Number(data.availableBalance)<Number(opportunity.minimumAmount)}>Use available balance</button></form>
     {confirmOpportunityId===opportunity.id&&<div className="investment-confirmation" role="group" aria-label={`Review ${opportunity.title} allocation`}><p>Review <b>{amount(value,translate('investmentNotSet'))}</b> from your {data?.accountMode} account to <b>{opportunity.title}</b>. Confirmation reserves funds and starts this internal allocation now or on schedule; no admin approval is needed, and the server rechecks eligibility.</p><p>{target===null?'No target estimate is configured.':`Illustrative target payout ${amount(target,translate('unavailableTarget'))}. Returns are modeled, not external or guaranteed.`}</p><div><button type="button" className="btn bg-white/5" onClick={()=>setConfirmOpportunityId('')} disabled={busy===opportunity.id}>Edit allocation</button><button type="button" className="btn bg-gold text-black" onClick={()=>void confirmAllocation(opportunity)} disabled={busy===opportunity.id}>{busy===opportunity.id?translate('submitting'):'Confirm allocation'}</button></div></div>}
    </article>;
   })}</div>:data?.opportunities.length?<p className="account-empty">No opportunities match these filters.</p>:<p className="account-empty">{translate('noOpportunities')}</p>}
  </section>
  <section className="account-panel card p-5 mt-4"><div className="account-panel-title"><div><h2>{translate('investmentActivity')}</h2></div><button type="button" className="text-link" onClick={()=>void load(true)}><RefreshCw size={14}/> {translate('investmentRefresh')}</button></div>
   {data?.requests.some(item=>item.status==='ACTIVE')&&<div className="investment-live-grid">{data.requests.filter(item=>item.status==='ACTIVE').map(item=><InvestmentProgressCard key={item.id} investment={{...item,title:item.opportunity.title}}/>)}</div>}
    {data?.requests.length?<>
     <div className="investment-activity-summary" aria-label="Investment activity counts"><div><b>{data.requests.length}</b><span>Total requests</span></div><div><b>{activeRequestCount}</b><span>Active or scheduled</span></div><div><b>{reviewRequestCount}</b><span>Awaiting review</span></div><div><b>{settledRequestCount}</b><span>Settled</span></div></div>
     <div className="investment-activity-filters"><label className="account-label">Search activity<input className="input" type="search" value={activitySearch} onChange={event=>setActivitySearch(event.target.value)} placeholder="Name, category or status"/></label><label className="account-label">Status<select className="input" value={activityStatus} onChange={event=>setActivityStatus(event.target.value as InvestmentActivityStatus)}>{(['ALL','PENDING_APPROVAL','APPROVED','ACTIVE','PAUSED','COMPLETED','REJECTED','CANCELLED','SETTLED'] as const).map(status=><option key={status} value={status}>{status==='ALL'?'All statuses':statusText(status)}</option>)}</select></label><label className="account-label">Sort by<select className="input" value={activitySort} onChange={event=>setActivitySort(event.target.value as InvestmentActivitySort)}><option value="NEWEST">Newest first</option><option value="OLDEST">Oldest first</option><option value="AMOUNT">Largest amount</option></select></label></div>
     {visibleRequests.length?<div className="investment-request-list">{visibleRequests.map(item=><article className="investment-request-row" key={item.id}><div><b>{item.opportunity.title}</b><span>{item.opportunity.category} · {amount(item.amount,translate('investmentNotSet'))} · {item.accountMode}</span><small>{translate('investmentRequestStatus',{date:new Date(item.requestedAt).toLocaleString(),maturity:item.maturesAt?translate('maturityStatus',{date:new Date(item.maturesAt).toLocaleDateString()}):''})}</small>{item.simulatedPayout!==null&&<small>Payout: {amount(item.simulatedPayout,translate('investmentNotSet'))}.</small>}{item.settlementReference&&<small>{translate('referenceRecorded',{reference:item.settlementReference})}{item.accountMode==='REAL'?translate('notIndependentlyVerified'):''}</small>}{(item.status==='SETTLED'||item.status==='COMPLETED')&&<InvestmentCompletionCard investment={{...item,title:item.opportunity.title}}/>}{item.status==='SETTLED'&&<button type="button" className="investment-reinvest-button mt-2" title="Reinvest settled payout" aria-label="Reinvest settled payout" onClick={()=>reinvestPrincipal(item)} disabled={!data.opportunities.some(opportunity=>opportunity.id===item.opportunityId)}><ArrowUpRight size={13} aria-hidden="true"/> Reinvest</button>}</div><span className={`status-pill ${item.accountMode==='DEMO'?'mode-demo':'mode-real'}`}>{statusText(item.status)}</span></article>)}</div>:<p className="account-empty" role="status">No investment activity matches these filters.</p>}
    </>:data&&<p className="account-empty">{translate('noInvestmentRequests')}</p>}
  </section>
 </main></>;
}
