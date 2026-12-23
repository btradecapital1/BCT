'use client';

import {useEffect,useRef,useState} from 'react';
import {useSession} from 'next-auth/react';
import {Bell,RotateCcw,Volume2} from 'lucide-react';
import {loadAccountPreferences,saveAccountPreferences} from '@/lib/account-preferences-client';
import {
	defaultNotificationSoundSettings,
	getNotificationSoundSettings,
	hasNotificationSoundSettings,
	notificationSoundCategories,
	notificationSoundSettingsEventName,
	normalizeNotificationSoundSettings,
	NotificationSoundCategory,
	NotificationSoundSettings,
	previewNotificationSound,
	saveNotificationSoundSettings,
	unlockNotificationAudio,
} from '@/lib/notification-sounds';

const categoryLabels:Record<NotificationSoundCategory,string>={
	newNotification:'New notification',
	orderSubmitted:'Order submitted',
	orderFilled:'Order filled',
	orderRejected:'Order rejected',
	depositApproved:'Deposit approved',
	depositRejected:'Deposit rejected',
	withdrawalApproved:'Withdrawal approved',
	withdrawalRejected:'Withdrawal rejected',
	withdrawalCompleted:'Withdrawal completed',
	adminMessage:'Admin message',
	priceAlert:'Price alert',
	securityImportant:'Important security notification',
};

export default function NotificationSoundSettingsPanel(){
	const {status,data:session}=useSession();
	const userId=session?.user?.id;
	const canSync=status==='authenticated'&&session?.user?.role==='USER';
	const [settings,setSettings]=useState<NotificationSoundSettings>(defaultNotificationSoundSettings);
	const [loading,setLoading]=useState(true);
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');
	const [previewing,setPreviewing]=useState<NotificationSoundCategory|null>(null);
	const accountSaveTimer=useRef<ReturnType<typeof setTimeout>|null>(null);

	useEffect(()=>{
		if(!userId){setLoading(false);setSettings(defaultNotificationSoundSettings);return}
		let active=true;
		setLoading(true);
		const localSettings=getNotificationSoundSettings(userId);
		setSettings(localSettings);
		const eventName=notificationSoundSettingsEventName();
		const sync=()=>setSettings(getNotificationSoundSettings(userId));
		window.addEventListener(eventName,sync);
		window.addEventListener('storage',sync);
		void (async()=>{
			if(canSync){
				try{
					const snapshot=await loadAccountPreferences(userId);
					const accountSettings=normalizeNotificationSoundSettings(snapshot.state?.synced?.notificationSoundSettings);
					if(snapshot.state?.synced?.notificationSoundSettings){
						const restored=saveNotificationSoundSettings(userId,accountSettings);
						if(active)setSettings(restored);
					}else if(hasNotificationSoundSettings(userId)){
						await saveAccountPreferences(userId,{notificationSoundSettings:localSettings});
					}
				}catch(exception){
					if(active)setError(exception instanceof Error?exception.message:'Unable to synchronize notification sound preferences.');
				}
			}
			if(active)setLoading(false);
		})();
		return()=>{
			active=false;
			if(accountSaveTimer.current){clearTimeout(accountSaveTimer.current);accountSaveTimer.current=null}
			window.removeEventListener(eventName,sync);
			window.removeEventListener('storage',sync);
		};
	},[userId,canSync]);

	function save(next:NotificationSoundSettings,debounceAccountSave=false){
		if(!userId)return false;
		setError('');setMessage('');
		try{
			const normalized=saveNotificationSoundSettings(userId,next);
			setSettings(normalized);
			if(canSync){
				setMessage('Saving sound preferences to your account…');
				const persist=()=>{
					accountSaveTimer.current=null;
					void saveAccountPreferences(userId,{notificationSoundSettings:normalized})
						.then(()=>setMessage('Sound preferences are saved to your BtradeCapital account.'))
						.catch(exception=>setError(exception instanceof Error?exception.message:'Unable to synchronize notification sound preferences.'));
				};
				if(accountSaveTimer.current)clearTimeout(accountSaveTimer.current);
				if(debounceAccountSave)accountSaveTimer.current=setTimeout(persist,450);
				else persist();
			}else setMessage('Sound preferences are saved on this device.');
			return true;
		}
		catch(exception){setError(exception instanceof Error?exception.message:'Unable to save sound preferences.');return false}
	}

	async function toggleSounds(enabled:boolean){
		const unlocked=enabled?await unlockNotificationAudio():true;
		if(save({...settings,enabled})&&enabled&&!unlocked)setError('Sound is enabled, but this browser did not unlock audio. Use a preview button or check browser audio settings.');
	}

	function toggleCategory(category:NotificationSoundCategory,enabled:boolean){
		save({...settings,categories:{...settings.categories,[category]:enabled}});
	}

	async function preview(category:NotificationSoundCategory){
		if(!userId||previewing)return;
		setPreviewing(category);setError('');setMessage('');
		try{
			const played=await previewNotificationSound(category,userId);
			if(!played)throw new Error('This browser could not play the preview. Try a current browser and interact with the page first.');
			setMessage(`${categoryLabels[category]} preview played.`);
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to play this preview.')}
		finally{setPreviewing(null)}
	}

	function restoreDefaults(){
		if(!userId)return;
		setError('');setMessage('');
		save({...defaultNotificationSoundSettings,categories:{...defaultNotificationSoundSettings.categories}});
	}

	return <section className="account-panel notification-sound-settings" aria-labelledby="notification-sounds-title">
		<div className="account-panel-title"><div><h3 id="notification-sounds-title">Notification sounds</h3><p className="account-panel-subtitle">Choose the sounds used while BtradeCapital is open. Background notification sounds remain controlled by your device.</p></div><Volume2 size={18} className="gold" aria-hidden="true"/></div>
		<div className="notification-sound-master">
			<label className="notification-sound-master-toggle"><input type="checkbox" checked={settings.enabled} disabled={loading||!userId} onChange={event=>void toggleSounds(event.target.checked)}/><span><b>Enable notification sounds</b><small>Audio starts after an explicit interaction, such as enabling sounds or previewing a tone.</small></span></label>
			<button type="button" className="button-secondary notification-sound-reset" disabled={loading||!userId} onClick={restoreDefaults}><RotateCcw size={14}/> Restore defaults</button>
		</div>
		<label className="notification-sound-volume"><span><b>Volume</b><output htmlFor="notification-sound-volume">{Math.round(settings.volume*100)}%</output></span><input id="notification-sound-volume" type="range" min="0" max="1" step="0.01" value={settings.volume} disabled={loading||!userId} onChange={event=>save({...settings,volume:Number(event.target.value)},true)}/></label>
		<div className="notification-sound-category-list" aria-label="Notification sound categories">
			{notificationSoundCategories.map(category=><div className="notification-sound-category" key={category}>
				<label><input type="checkbox" checked={settings.categories[category]} disabled={loading||!userId} onChange={event=>toggleCategory(category,event.target.checked)}/><span>{categoryLabels[category]}</span></label>
				<button type="button" className="button-secondary" aria-label={`Preview ${categoryLabels[category]} sound`} disabled={loading||!userId||previewing!==null} onClick={()=>void preview(category)}><Bell size={13}/>{previewing===category?'Playing…':'Preview'}</button>
			</div>)}
		</div>
		<p className="notification-sound-note">Sounds play for new notifications while this page is visible; history never triggers playback. {canSync?'Preferences sync with your BtradeCapital account; browser audio permissions remain device-specific.':'Preferences are saved in this browser; audio permissions remain device-specific.'}</p>
		{error&&<p className="account-callout notification-sound-feedback" role="alert">{error}</p>}
		{message&&<p className="notification-sound-feedback is-success" role="status">{message}</p>}
	</section>;
}
