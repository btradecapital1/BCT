'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import type {FormEvent} from 'react';
import {ApiError,createNuanceConversation,MediaAccessError} from '@nuancelabs/js-sdk';
import type {Conversation,ToolCall,ToolOutput} from '@nuancelabs/js-sdk';
import {useSession} from 'next-auth/react';
import {Bot,LoaderCircle,Mic,MicOff,Minimize2,Send,Signal,X} from 'lucide-react';

type TextMessage={role:'user'|'assistant';content:string};
type VoiceState='idle'|'connecting'|'connected'|'failed'|'disconnected';

function voiceError(error:unknown){
	if(error instanceof MediaAccessError){
		return error.reason==='permission-denied'
			?'Microphone permission was denied. Allow microphone access in your browser and try again.'
			:'A microphone could not be opened. Check your device and browser permissions.';
	}
	if(error instanceof ApiError){
		if(error.status===401)return 'The voice session expired before it could start. Please try again.';
		if(error.status===429||error.status===409)return 'Nuance is temporarily at capacity or unavailable for this account. Text assistance remains available.';
		if(error.status===503)return 'Nuance voice is temporarily unavailable. Text assistance remains available.';
	}
	return 'The voice connection could not be started. Check your network or continue by text.';
}

async function runAccountTool(call:ToolCall):Promise<ToolOutput>{
	if(call.name!=='get_my_account_overview')return {error:{message:'This BtradeCapital AI tool is not available.'}};
	try{
		const response=await fetch('/api/assistant/tools',{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({name:call.name,arguments:call.arguments??{}}),
			cache:'no-store',
		});
		const result=await response.json() as Record<string,unknown>&{error?:string};
		if(!response.ok)return {error:{message:result.error||'Your authenticated BtradeCapital account information is unavailable.'}};
		return result;
	}catch{
		return {error:{message:'The BtradeCapital account lookup failed. No account action was performed.'}};
	}
}

export default function AureviaAiLauncher(){
	const {data,status}=useSession();
	const [open,setOpen]=useState(false);
	const [voiceState,setVoiceState]=useState<VoiceState>('idle');
	const [voiceErrorText,setVoiceErrorText]=useState('');
	const [voiceStatus,setVoiceStatus]=useState('');
	const [isMuted,setIsMuted]=useState(false);
	const [speaker,setSpeaker]=useState<'user'|'avatar'|null>(null);
	const [avatarVideoAvailable,setAvatarVideoAvailable]=useState(false);
	const [voiceTranscript,setVoiceTranscript]=useState('');
	const [messages,setMessages]=useState<TextMessage[]>([{
		role:'assistant',
		content:'Hello, I’m BtradeCapital AI. I can help explain BtradeCapital features, financial terms, and your own account information. What would you like to know?',
	}]);
	const [question,setQuestion]=useState('');
	const [textBusy,setTextBusy]=useState(false);
	const [textError,setTextError]=useState('');
	const videoRef=useRef<HTMLVideoElement>(null);
	const audioRef=useRef<HTMLAudioElement>(null);
	const conversationRef=useRef<Conversation|null>(null);
	const detachEventsRef=useRef<Array<()=>void>>([]);
	const transcriptSpeakerRef=useRef<'user'|'assistant'|null>(null);

	const endVoice=useCallback(async()=>{
		const conversation=conversationRef.current;
		conversationRef.current=null;
		detachEventsRef.current.forEach(detach=>detach());
		detachEventsRef.current=[];
		if(conversation){
			try{await conversation.disconnect()}
			catch{setVoiceErrorText('The voice session could not close cleanly. The connection will end when its session expires.')}
		}
		setVoiceState('disconnected');
		setAvatarVideoAvailable(false);
		setIsMuted(false);
		setSpeaker(null);
	},[]);

	useEffect(()=>()=>{void endVoice()},[endVoice]);

	const startVoice=useCallback(async()=>{
		if(conversationRef.current)return;
		setVoiceErrorText('');
		setAvatarVideoAvailable(false);
		transcriptSpeakerRef.current=null;
		setVoiceStatus('Requesting a secure voice session…');
		setVoiceState('connecting');
		try{
			const conversation=createNuanceConversation({
				token:async()=>{
					const response=await fetch('/api/assistant/nuance-token',{method:'POST',cache:'no-store'});
					const result=await response.json() as {token?:string;error?:string};
					if(!response.ok||!result.token)throw new Error(result.error||'A voice session could not be authorized.');
					return result.token;
				},
				mediaDevices:{cameraEnabled:false},
				maxSessionSeconds:900,
				visitorId:false,
			});
			conversationRef.current=conversation;
			detachEventsRef.current.push(conversation.onChange(event=>{
				if(event.type==='state-changed'){
					if(event.state==='connected')setVoiceState('connected');
					else if(event.state==='connecting'||event.state==='queued')setVoiceState('connecting');
					else if(event.state==='failed')setVoiceState('failed');
					else if(event.state==='disconnected')setVoiceState('disconnected');
				}
				if(event.type==='avatar-preparing')setVoiceStatus('BtradeCapital AI is preparing the voice conversation…');
				if(event.type==='tracks-changed'){
					const video=videoRef.current;
					const audio=audioRef.current;
					const avatarVideo=conversation.avatar.videoTrack;
					const avatarAudio=conversation.avatar.audioTrack;
					if(video&&avatarVideo){
						avatarVideo.attach(video);
						setAvatarVideoAvailable(true);
					}
					if(audio&&avatarAudio)avatarAudio.attach(audio);
				}
				if(event.type==='avatar-presented'){
					setVoiceStatus('');
					void conversation.sendInterfaceEvent({type:'response.create',response:{instructions:'Greet the user as BtradeCapital AI, briefly say you are ready to help, and ask what they would like to know.'}});
				}
				if(event.type==='speaking-changed')setSpeaker(event.isSpeaking?event.participant:null);
				if(event.type==='network-changed'){
					setVoiceStatus(event.quality==='good'?'Connection quality is good.':event.quality==='poor'?'Network connection is weak; voice may be interrupted.':'Network connection was lost. Try reconnecting or use text.');
				}
				if(event.type==='join-slow')setVoiceStatus('Still connecting. A VPN or browser privacy setting may be blocking the call.');
				if(event.type==='media-failed')setVoiceErrorText(voiceError(event.error));
				if(event.type==='session-ended'){
					setVoiceState('disconnected');
					setSpeaker(null);
					if(event.message)setVoiceStatus(event.message);
					if(event.reason==='connection-lost'||event.endReason==='error')setVoiceErrorText('The voice connection ended unexpectedly. You can reconnect or continue by text.');
				}
			}));
			detachEventsRef.current.push(conversation.onInterfaceEvent(event=>{
				if(event.type==='session.input_transcript.done'&&typeof event.transcript==='string'){
					transcriptSpeakerRef.current='user';
					setVoiceTranscript(current=>`${current}${current?'\n':''}You: ${event.transcript}`);
				}
				if(event.type==='session.output_transcript.delta'&&typeof event.delta==='string'){
					if(transcriptSpeakerRef.current!=='assistant'){
						transcriptSpeakerRef.current='assistant';
						setVoiceTranscript(current=>`${current}${current?'\n':''}BtradeCapital AI: ${event.delta}`);
					}else{
						setVoiceTranscript(current=>`${current}${event.delta}`);
					}
				}
			}));
			detachEventsRef.current.push(conversation.onToolCall(async call=>{
				await conversation.sendToolResult(call.callId,await runAccountTool(call));
			}));
			await conversation.connect();
			if(conversation.state==='connected')setVoiceState('connected');
		}catch(error){
			conversationRef.current=null;
			detachEventsRef.current.forEach(detach=>detach());
			detachEventsRef.current=[];
			setVoiceState('failed');
			setVoiceErrorText(error instanceof Error&&error.message!==''
				?error.message.includes('voice session could not be authorized')?error.message:voiceError(error)
				:voiceError(error));
		}
	},[]);

	const toggleMute=useCallback(async()=>{
		const conversation=conversationRef.current;
		if(!conversation||conversation.state!=='connected')return;
		try{
			if(isMuted)await conversation.user.unmuteAudio();
			else await conversation.user.muteAudio();
			setIsMuted(!isMuted);
		}catch{
			setVoiceErrorText('The microphone setting could not be changed. Check browser permissions and try again.');
		}
	},[isMuted]);

	async function askByText(event:FormEvent<HTMLFormElement>){
		event.preventDefault();
		const text=question.trim();
		if(!text||textBusy)return;
		setTextBusy(true);
		setQuestion('');
		setTextError('');
		setMessages(current=>[...current,{role:'user',content:text}]);
		try{
			const history=messages.slice(-8).map(message=>({role:message.role,content:message.content}));
			const response=await fetch('/api/support/assistant',{
				method:'POST',
				headers:{'content-type':'application/json'},
				body:JSON.stringify({question:text,history}),
				cache:'no-store',
			});
			const result=await response.json() as {answer?:string;error?:string};
			if(!response.ok||!result.answer)throw new Error(result.error||'Text assistance is temporarily unavailable.');
			setMessages(current=>[...current,{role:'assistant',content:result.answer!}]);
		}catch(error){
			setTextError(error instanceof Error?error.message:'Text assistance is temporarily unavailable.');
		}finally{
			setTextBusy(false);
		}
	}

	if(status!=='authenticated'||data?.user?.role!=='USER')return null;

	const voiceActive=voiceState==='connecting'||voiceState==='connected';
	return <div className="aurevia-ai-root">
		<section className="aurevia-ai-panel" aria-label="BtradeCapital AI assistant" hidden={!open}>
			<header className="aurevia-ai-header">
				<div><span className="aurevia-ai-eyebrow">AUREVIA EXCHANGE</span><h2>BtradeCapital AI</h2><p>AI assistant · voice and text</p></div>
				<button type="button" className="aurevia-ai-icon-button" aria-label="Minimize BtradeCapital AI" onClick={()=>setOpen(false)}><Minimize2 size={17}/></button>
			</header>
			<div className="aurevia-ai-content">
				{voiceActive&&<section className="aurevia-ai-voice" aria-label="Voice conversation">
					<div className={`aurevia-ai-avatar ${speaker==='avatar'?'is-speaking':''}`}>
						{avatarVideoAvailable?<video ref={videoRef} autoPlay playsInline muted aria-label="BtradeCapital AI avatar"/>:<div className="aurevia-ai-avatar-placeholder"><Bot size={34}/><span>Voice conversation</span></div>}
						<audio ref={audioRef} autoPlay playsInline/>
					</div>
					<p className="aurevia-ai-voice-state" role="status">{voiceState==='connecting'?'Connecting to Nuance Live…':speaker==='avatar'?'BtradeCapital AI is speaking':speaker==='user'?'Listening to you':isMuted?'Microphone muted':'Listening'}</p>
					{!avatarVideoAvailable&&voiceState==='connected'&&<p className="aurevia-ai-hint">Video avatar is not available in this session. Voice remains active.</p>}
					{voiceStatus&&<p className="aurevia-ai-hint" role="status">{voiceStatus}</p>}
					<div className="aurevia-ai-voice-controls">
						<button type="button" onClick={()=>void toggleMute()} disabled={voiceState!=='connected'} aria-label={isMuted?'Unmute microphone':'Mute microphone'} title={isMuted?'Unmute microphone':'Mute microphone'}>{isMuted?<MicOff size={17}/>:<Mic size={17}/>}<span>{isMuted?'Unmute':'Mute'}</span></button>
						<button type="button" onClick={()=>void endVoice()} aria-label="End voice conversation" title="End voice conversation"><X size={17}/><span>End voice</span></button>
					</div>
				</section>}
				{!voiceActive&&<div className="aurevia-ai-voice-start">
					<p>Start a live voice conversation. Your microphone is requested only after you choose to connect; your camera stays off.</p>
					<button type="button" className="aurevia-ai-start-button" onClick={()=>void startVoice()}><Mic size={16}/> Start voice conversation</button>
					{voiceState==='failed'&&<p className="aurevia-ai-error" role="alert">{voiceErrorText}</p>}
				</div>}
				{voiceErrorText&&voiceActive&&<p className="aurevia-ai-error" role="alert">{voiceErrorText}</p>}
				<div className="aurevia-ai-messages" aria-live="polite" aria-relevant="additions text">
					{messages.map((message,index)=><article className={`aurevia-ai-message ${message.role==='user'?'is-user':''}`} key={`${index}-${message.role}`}><span>{message.role==='user'?'YOU':'AUREVIA AI'}</span><p>{message.content}</p></article>)}
					{textBusy&&<p className="aurevia-ai-loading" role="status"><LoaderCircle size={15}/> Checking verified BtradeCapital information…</p>}
					{voiceTranscript&&<details className="aurevia-ai-transcript"><summary>Voice transcript</summary><p>{voiceTranscript}</p></details>}
				</div>
				{textError&&<p className="aurevia-ai-error" role="alert">{textError}</p>}
				<form className="aurevia-ai-input" onSubmit={askByText}>
					<input value={question} onChange={event=>setQuestion(event.target.value)} maxLength={800} placeholder="Ask BtradeCapital AI" aria-label="Ask BtradeCapital AI by text" disabled={textBusy}/>
					<button type="submit" disabled={!question.trim()||textBusy} aria-label="Send message">{textBusy?<LoaderCircle size={16}/>:<Send size={16}/>}</button>
				</form>
			</div>
			<footer className="aurevia-ai-footer"><Signal size={13}/> Account data is read-only. Financial actions remain in BtradeCapital’s existing workflows.</footer>
		</section>
		<button type="button" className="aurevia-ai-launcher" aria-expanded={open} aria-label={open?'Close BtradeCapital AI':'Open BtradeCapital AI'} onClick={()=>setOpen(value=>!value)}>
			{open?<X size={20}/>:<><Bot size={19}/><span>BtradeCapital AI</span></>}
			{voiceActive&&<span className="aurevia-ai-live-dot" aria-label="Voice conversation active"/>}
		</button>
	</div>;
}
