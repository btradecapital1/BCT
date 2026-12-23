'use client';

import {useCallback,useEffect,useRef} from 'react';
import {useSession} from 'next-auth/react';
import {getOrCreateDeviceId,readWorkspaceState,workspaceStorageKey,writeWorkspaceState} from '@/lib/workspace-persistence';

type TradingLayout='standard'|'chart-focus'|'compact';
type SyncedState={timeframe?:string;selectedMarket?:string;tradingLayout?:TradingLayout;dashboardArrangement?:string[]};

export const dashboardLayoutEvent='aurevia-dashboard-layout';

export default function WorkspacePreferenceSync(){
	const {status,data:session}=useSession();
	const revision=useRef(0);
	const saveTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
	const userId=status==='authenticated'&&session?.user?.role==='USER'?session.user.id:'';

	useEffect(()=>{
		if(!userId)return;
		let active=true;
		try{
			const deviceId=getOrCreateDeviceId();
			const key=workspaceStorageKey(deviceId,userId);
			const localLayout=readWorkspaceState(localStorage,key)?.tradingLayout;
			if(localLayout){
				document.documentElement.dataset.dashboardLayout=localLayout;
				window.dispatchEvent(new CustomEvent(dashboardLayoutEvent,{detail:{layout:localLayout,persist:false}}));
			}
		}catch(error){
			console.warn('Device workspace preference could not be restored.',{errorName:error instanceof Error?error.name:'UnknownError'});
		}
		void fetch('/api/account/workspace-preferences',{cache:'no-store'}).then(async response=>{
			const result=await response.json();
			if(!response.ok||!active)return;
			revision.current=Number(result.revision)||0;
			const synced=result.state?.synced as SyncedState|undefined;
			if(synced?.tradingLayout&&['standard','chart-focus','compact'].includes(synced.tradingLayout)){
				document.documentElement.dataset.dashboardLayout=synced.tradingLayout;
				window.dispatchEvent(new CustomEvent(dashboardLayoutEvent,{detail:{layout:synced.tradingLayout,persist:false}}));
			}
		}).catch(error=>console.warn('Account workspace preferences could not be loaded.',{errorName:error instanceof Error?error.name:'UnknownError'}));
		return()=>{active=false};
	},[userId]);

	const saveLayout=useCallback(async(value:TradingLayout)=>{
		if(!userId)return;
		try{
			const deviceId=getOrCreateDeviceId();
			const key=workspaceStorageKey(deviceId,userId);
			const state=readWorkspaceState(localStorage,key);
			writeWorkspaceState(localStorage,key,{...state,tradingLayout:value});
		}catch(error){
			console.warn('Device workspace preference could not be saved.',{errorName:error instanceof Error?error.name:'UnknownError'});
		}
		try{
			let response=await fetch('/api/account/workspace-preferences',{method:'PUT',headers:{'content-type':'application/json'},cache:'no-store',body:JSON.stringify({revision:revision.current,synced:{tradingLayout:value}})});
			if(response.status===409){
				const latest=await fetch('/api/account/workspace-preferences',{cache:'no-store'});
				if(!latest.ok)throw new Error(`Preference refresh failed with status ${latest.status}.`);
				const snapshot=await latest.json();
				revision.current=Number(snapshot.revision)||0;
				response=await fetch('/api/account/workspace-preferences',{method:'PUT',headers:{'content-type':'application/json'},cache:'no-store',body:JSON.stringify({revision:revision.current,synced:{tradingLayout:value}})});
			}
			if(!response.ok)throw new Error(`Preference save failed with status ${response.status}.`);
			const saved=await response.json();
			revision.current=Number(saved.revision)||revision.current;
		}catch(error){
			console.warn('Account workspace preference could not be synchronized.',{errorName:error instanceof Error?error.name:'UnknownError'});
		}
	},[userId]);

	useEffect(()=>{
		const change=(event:Event)=>{
			const detail=(event as CustomEvent<{layout:TradingLayout;persist?:boolean}>).detail;
			const value=detail?.layout;
			if(!['standard','chart-focus','compact'].includes(value))return;
			document.documentElement.dataset.dashboardLayout=value;
			if(detail.persist===false)return;
			if(saveTimer.current)clearTimeout(saveTimer.current);
			saveTimer.current=setTimeout(()=>void saveLayout(value),450);
		};
		window.addEventListener(dashboardLayoutEvent,change);
		return()=>{
			window.removeEventListener(dashboardLayoutEvent,change);
			if(saveTimer.current)clearTimeout(saveTimer.current);
		};
	},[saveLayout]);

	return null;
}
