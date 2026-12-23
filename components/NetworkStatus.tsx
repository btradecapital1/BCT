'use client';

import {useEffect,useRef,useState} from 'react';

export default function NetworkStatus(){
	const [online,setOnline]=useState(true);
	const [restored,setRestored]=useState(false);
	const restoredTimer=useRef<number|undefined>(undefined);

	useEffect(()=>{
		setOnline(navigator.onLine);
		const goOffline=()=>{setOnline(false);setRestored(false)};
		const goOnline=()=>{
			setOnline(true);
			setRestored(true);
			window.clearTimeout(restoredTimer.current);
			restoredTimer.current=window.setTimeout(()=>setRestored(false),4_000);
		};
		window.addEventListener('offline',goOffline);
		window.addEventListener('online',goOnline);
		return()=>{
			window.removeEventListener('offline',goOffline);
			window.removeEventListener('online',goOnline);
			window.clearTimeout(restoredTimer.current);
		};
	},[]);

	if(online&&!restored)return null;
	return <div className={`network-status${online?' is-online':' is-offline'}`} role="status" aria-live="polite">
		<span aria-hidden="true"/>{online?'Connection restored.':'You are offline. Live prices and account information may be unavailable.'}
	</div>;
}
