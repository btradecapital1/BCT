'use client';

import {useEffect,useRef} from 'react';
import {useSession} from 'next-auth/react';
import {usePathname} from 'next/navigation';
import {getOrCreateDeviceId,isRestorableWorkspacePath,readWorkspaceState,workspaceStorageKey,writeWorkspaceState} from '@/lib/workspace-persistence';

export default function WorkspaceContinuity(){
	const {data:session,status}=useSession();
	const pathname=usePathname();
	const registeredDevice=useRef('');
	const userId=status==='authenticated'&&session?.user?.role==='USER'?session.user.id:'';

	useEffect(()=>{
		if(!userId)return;
		try{
			const deviceId=getOrCreateDeviceId();
			const storageKey=workspaceStorageKey(deviceId,userId);
			if(isRestorableWorkspacePath(pathname)){
				const state=readWorkspaceState(localStorage,storageKey);
				if(pathname==='/'&&state?.lastPath&&state.lastPath!=='/')return;
				writeWorkspaceState(localStorage,storageKey,{...state,lastPath:pathname});
			}
		}catch(error){
			console.warn('Unable to persist this device workspace.',{errorName:error instanceof Error?error.name:'UnknownError'});
		}
	},[pathname,userId]);

	useEffect(()=>{
		if(!userId){
			registeredDevice.current='';
			return;
		}
		let deviceId:string;
		try{deviceId=getOrCreateDeviceId()}catch(error){
			console.warn('Unable to initialize this device.',{errorName:error instanceof Error?error.name:'UnknownError'});
			return;
		}
		const registrationKey=`${userId}:${deviceId}`;
		if(registeredDevice.current===registrationKey)return;
		const registerDevice=async()=>{
			if(!navigator.onLine)return;
			try{
					const friendlyDeviceLabel=navigator.userAgent.includes('Mobile')?'Mobile device':'Desktop device';
				const response=await fetch('/api/security/sessions/device',{
					method:'PUT',
					cache:'no-store',
					headers:{'content-type':'application/json'},
					body:JSON.stringify({deviceId,deviceLabel:friendlyDeviceLabel}),
				});
				if(!response.ok){
					if(response.status!==401)console.warn('This device could not be associated with the current session.',{status:response.status});
					return;
				}
				registeredDevice.current=registrationKey;
			}catch(error){
				console.warn('This device could not be associated with the current session.',{errorName:error instanceof Error?error.name:'UnknownError'});
			}
		};
		const retryRegistration=()=>void registerDevice();
		void registerDevice();
		window.addEventListener('online',retryRegistration);
		return()=>{
			window.removeEventListener('online',retryRegistration);
		};
	},[userId]);

	return null;
}
