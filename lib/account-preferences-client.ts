'use client';

import type {NotificationSoundSettings} from '@/lib/notification-sounds';

export type AccountAppearancePreferences = {
	accent:'violet'|'rose'|'blue'|'green'|'amber'|'forest';
	textSize:'sm'|'default'|'lg'|'xl';
	uiStyle:'rounded'|'soft'|'crisp';
};

export type AccountPreferenceUpdate = {
	appearancePreferences?:AccountAppearancePreferences;
	notificationSoundSettings?:NotificationSoundSettings;
};

export type AccountPreferenceSnapshot = {
	revision:number;
	state:{synced?:Record<string,unknown>}|null;
};

const revisions=new Map<string,number>();
const pendingSaves=new Map<string,Promise<void>>();

async function loadSnapshot(userId:string):Promise<AccountPreferenceSnapshot>{
	const response=await fetch('/api/account/workspace-preferences',{cache:'no-store'});
	if(!response.ok)throw new Error(`Account preference request failed with status ${response.status}.`);
	const snapshot=await response.json() as AccountPreferenceSnapshot;
	if(!Number.isInteger(snapshot.revision)||snapshot.revision<0)throw new Error('The account preference response was invalid.');
	revisions.set(userId,snapshot.revision);
	return snapshot;
}

async function persistPreferences(userId:string,update:AccountPreferenceUpdate){
	let revision=revisions.get(userId);
	if(revision===undefined)revision=(await loadSnapshot(userId)).revision;

	for(let attempt=0;attempt<3;attempt++){
		const response=await fetch('/api/account/workspace-preferences',{
			method:'PUT',
			headers:{'content-type':'application/json'},
			cache:'no-store',
			body:JSON.stringify({revision,synced:update}),
		});
		if(response.status===409){
			revision=(await loadSnapshot(userId)).revision;
			continue;
		}
		if(!response.ok)throw new Error(`Account preference save failed with status ${response.status}.`);
		const saved=await response.json() as AccountPreferenceSnapshot;
		if(!Number.isInteger(saved.revision)||saved.revision<0)throw new Error('The saved account preference response was invalid.');
		revisions.set(userId,saved.revision);
		return;
	}

	throw new Error('Account preferences changed repeatedly on another device. Please try again.');
}

export async function loadAccountPreferences(userId:string){
	if(!userId)throw new TypeError('An authenticated account is required.');
	return loadSnapshot(userId);
}

export function saveAccountPreferences(userId:string,update:AccountPreferenceUpdate){
	if(!userId) return Promise.reject(new TypeError('An authenticated account is required.'));
	const previous=pendingSaves.get(userId)??Promise.resolve();
	const pending=previous.catch(()=>undefined).then(()=>persistPreferences(userId,update));
	pendingSaves.set(userId,pending);
	return pending.finally(()=>{
		if(pendingSaves.get(userId)===pending)pendingSaves.delete(userId);
	});
}
