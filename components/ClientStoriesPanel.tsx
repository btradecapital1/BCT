'use client';

import {useEffect,useRef,useState} from 'react';
import Image from 'next/image';
import {Check,ImageOff,LoaderCircle,ShieldCheck,Trash2} from 'lucide-react';
import {resolveClientStoryImage} from '@/lib/client-story-media';

type StoryStatus='DRAFT'|'PENDING_VERIFICATION'|'VERIFIED'|'PUBLISHED'|'REJECTED'|'ARCHIVED';
type AdminUser={id:string;email:string;name:string|null};
type AuditItem={id:string;action:string;createdAt:string;actor:{name:string|null;email:string}|null;metadata:Record<string,unknown>|null};
type StoryComment={id:string;content:string;status:'PENDING'|'APPROVED'|'REJECTED';createdAt:string;user:{id:string;email:string};moderator:{name:string|null;email:string}|null;story:{id:string;displayName:string;title:string|null;publicationStatus:StoryStatus}};
type Story={id:string;displayName:string;country:string|null;cityOrRegion:string|null;title:string|null;quote:string;rating:number|null;imageReference:string|null;imageUrl?:string|null;userId:string|null;verifiedClient:boolean;verifiedWithdrawalId:string|null;withdrawalAmount:string|null;currency:string|null;transactionVerified:boolean;consentConfirmed:boolean;showWithdrawalAmount:boolean;displayCurrency:string|null;publicationStatus:StoryStatus;source:string|null;adminNote:string|null;user:{id:string;email:string;name:string|null;kycStatus:string}|null;withdrawal:{id:string;status:string;accountMode:string;type:string;amount:string;currency:string;userId:string}|null;auditHistory:AuditItem[]};

export default function ClientStoriesPanel(){
	const [stories,setStories]=useState<Story[]>([]);
	const [users,setUsers]=useState<AdminUser[]>([]);
	const [comments,setComments]=useState<StoryComment[]>([]);
	const [loading,setLoading]=useState(true);
	const [error,setError]=useState('');
	const [commentsError,setCommentsError]=useState('');
	const [message,setMessage]=useState('');
	const [createName,setCreateName]=useState('');
	const [createCountry,setCreateCountry]=useState('');
	const [createCity,setCreateCity]=useState('');
	const [createTitle,setCreateTitle]=useState('');
	const [createRating,setCreateRating]=useState('');
	const [createQuote,setCreateQuote]=useState('');
	const [createImage,setCreateImage]=useState<File|null>(null);
	const [createImagePreview,setCreateImagePreview]=useState('');
	const [createConsent,setCreateConsent]=useState(false);
	const [createBusy,setCreateBusy]=useState(false);
	const createImageInput=useRef<HTMLInputElement>(null);

	useEffect(()=>{
		if(!createImage){setCreateImagePreview('');return}
		const preview=URL.createObjectURL(createImage);
		setCreateImagePreview(preview);
		return()=>URL.revokeObjectURL(preview);
	},[createImage]);

	function clearCreateForm(){
		setCreateName('');setCreateCountry('');setCreateCity('');setCreateTitle('');setCreateRating('');setCreateQuote('');setCreateImage(null);setCreateConsent(false);
		if(createImageInput.current)createImageInput.current.value='';
	}

	async function load(){
		setLoading(true);
		try{
			const response=await fetch('/api/admin/client-stories',{cache:'no-store'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to load client stories.');
			setStories(result.stories);setUsers(result.users);setError('');
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to load client stories.');}
		finally{setLoading(false);}
	}

	async function loadComments(){
		try{
			const response=await fetch('/api/admin/client-stories/comments',{cache:'no-store'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to load testimonial comments.');
			setComments(result.comments);setCommentsError('');
		}catch(exception){setCommentsError(exception instanceof Error?exception.message:'Unable to load testimonial comments.');}
	}

	useEffect(()=>{void load()},[]);
	useEffect(()=>{void loadComments()},[]);

	async function moderateComment(comment:StoryComment,status:'APPROVED'|'REJECTED'){
		setCommentsError('');
		try{
			const response=await fetch('/api/admin/client-stories/comments',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({commentId:comment.id,status})});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to update this comment.');
			await loadComments();
		}catch(exception){setCommentsError(exception instanceof Error?exception.message:'Unable to update this comment.');}
	}

	async function createStory(publish:boolean){
		if(createBusy||createName.trim().length<2||createQuote.trim().length<1||(publish&&(!createConsent||!createImage)))return;
		setCreateBusy(true);setError('');setMessage('');
		let created=false;
		let photoUploaded=false;
		try{
			const response=await fetch('/api/admin/client-stories',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
				displayName:createName.trim(),
				country:createCountry.trim()||null,
				cityOrRegion:createCity.trim()||null,
				title:createTitle.trim()||null,
				quote:createQuote.trim(),
				rating:createRating?Number(createRating):null,
				consentConfirmed:createConsent,
				publicationStatus:'DRAFT',
				source:'admin',
			})});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to create story.');
			created=true;
			if(createImage){
				const form=new FormData();form.append('storyId',result.id);form.append('file',createImage);
				const imageResponse=await fetch('/api/admin/client-stories/image',{method:'POST',body:form});
				const imageResult=await imageResponse.json();
				if(!imageResponse.ok)throw new Error(imageResult.error||'The story was created, but its photo could not be uploaded.');
				photoUploaded=true;
			}
			if(publish){
				const publishResponse=await fetch('/api/admin/client-stories',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({storyId:result.id,publicationStatus:'PUBLISHED'})});
				const publishResult=await publishResponse.json();
				if(!publishResponse.ok)throw new Error(publishResult.error||'The photo is saved, but the story could not be published.');
			}
			setMessage(publish?'Story created and published.':'Story draft created.');
			clearCreateForm();
			await load();
		}catch(exception){
			const errorMessage=exception instanceof Error?exception.message:'Unable to create story.';
			if(created){
				setMessage(publish
					?photoUploaded?'Draft saved with its photo; it was not published.':'Draft saved without its photo; it was not published.'
					:photoUploaded?'Draft saved with its photo.':'Draft saved without its photo.');
				clearCreateForm();
				await load();
			}
			setError(errorMessage);
		}
		finally{setCreateBusy(false)}
	}


	async function update(story:Story,payload:Record<string,unknown>){
		setError('');setMessage('');
		try{
			const response=await fetch('/api/admin/client-stories',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({storyId:story.id,...payload})});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to update this story.');
			setMessage(`${story.displayName}: ${String(payload.publicationStatus||'changes saved').replaceAll('_',' ').toLowerCase()}.`);
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to update this story.');}
	}

	async function remove(story:Story){
		if(!window.confirm(`Move "${story.displayName}" to Deleted Items? Its publication will stop immediately and it can be restored later.`))return;
		setError('');setMessage('');
		try{
			const response=await fetch('/api/admin/client-stories',{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({storyId:story.id})});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to move this story to Deleted Items.');
			setMessage(`${story.displayName} moved to Deleted Items.`);
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to move this story to Deleted Items.');}
	}

	async function uploadImage(story:Story,file:File){
		const body=new FormData();body.append('storyId',story.id);body.append('file',file);
		const response=await fetch('/api/admin/client-stories/image',{method:'POST',body});
		const result=await response.json();
		if(!response.ok)throw new Error(result.error||'Unable to upload this story photo.');
		await load();
		if(result.previousPhotoCleanupPending)setMessage('Photo replaced, but cleanup of the previous private photo could not be confirmed.');
		return result as {imageReference:string;imageUrl:string;previousPhotoCleanupPending:boolean};
	}

	async function removeImage(story:Story){
		setError('');setMessage('');
		const response=await fetch('/api/admin/client-stories/image',{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({storyId:story.id})});
		const result=await response.json();
		if(!response.ok)throw new Error(result.error||'Unable to remove this story photo.');
		setMessage(result.cleanupPending?'Photo removed from the story, but private-storage cleanup could not be confirmed.':'Story photo removed.');
		await load();
	}

	return <section id="client-stories" className="card p-4 sm:p-5">
		<header className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-bold">Client stories & profiles</h2><p className="muted mt-1 text-sm">Create, edit, and publish stories visible to all visitors on Home and /client-stories.</p></div><button className="btn min-h-11 bg-white/5" type="button" onClick={()=>void load()} disabled={loading}>{loading?<LoaderCircle size={16} className="animate-spin"/>:'Refresh'}</button></header>
		{error&&<p role="alert" className="mt-3 text-sm text-loss">{error}</p>}{message&&<p role="status" className="mt-3 text-sm text-profit">{message}</p>}
		<div className="mt-4 grid gap-3 rounded-xl border border-white/10 bg-black/20 p-4">
			<h3 className="text-sm font-semibold">New story / profile</h3>
			<div className="grid gap-3 sm:grid-cols-2">
				<label className="text-xs muted">Client name / display name<input className="input mt-1" value={createName} onChange={e=>setCreateName(e.target.value)} maxLength={120} required/></label>
				<label className="text-xs muted">Optional title<input className="input mt-1" value={createTitle} onChange={e=>setCreateTitle(e.target.value)} maxLength={120}/></label>
				<label className="text-xs muted">Country (optional)<input className="input mt-1" value={createCountry} onChange={e=>setCreateCountry(e.target.value)} maxLength={80}/></label>
				<label className="text-xs muted">City / region<input className="input mt-1" value={createCity} onChange={e=>setCreateCity(e.target.value)} maxLength={120}/></label>
				<label className="text-xs muted">Rating (optional)<select className="input mt-1" value={createRating} onChange={e=>setCreateRating(e.target.value)}><option value="">No rating</option>{[1,2,3,4,5].map(value=><option key={value} value={value}>{value} / 5</option>)}</select></label>
				<label className="text-xs muted">Photo (required to publish)<input ref={createImageInput} className="input mt-1" type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>setCreateImage(e.target.files?.[0]||null)}/></label>
			</div>
			{createImagePreview&&<div className="relative h-48 max-w-xs overflow-hidden rounded-xl border border-white/10"><Image src={createImagePreview} alt={`Preview of ${createImage?.name||'selected testimonial photo'}`} fill unoptimized className="object-cover"/></div>}
			<label className="text-xs muted">Testimonial content<textarea className="input mt-1 min-h-24" value={createQuote} onChange={e=>setCreateQuote(e.target.value)} maxLength={3000} required/></label>
			<label className="flex items-start gap-2 text-xs muted"><input type="checkbox" checked={createConsent} onChange={e=>setCreateConsent(e.target.checked)}/><span>Consent to publish this testimonial has been obtained. Required before publishing.</span></label>
			<div className="flex flex-wrap gap-2">
				<button type="button" className="btn bg-white/10" disabled={createBusy} onClick={()=>void createStory(false)}>{createBusy?'Saving…':'Save draft'}</button>
				<button type="button" className="btn bg-gold text-black" disabled={createBusy||!createConsent||!createImage} onClick={()=>void createStory(true)}>{createBusy?'Publishing…':'Publish now'}</button>
			</div>
		</div>
		{loading&&!stories.length?<p className="mt-4 muted">Loading stories…</p>:stories.length?<div className="mt-4 space-y-4">{stories.map(story=><ClientStoryEditor key={story.id} story={story} users={users} onUpdate={update} onUpload={uploadImage} onRemoveImage={removeImage} onDelete={remove}/>)}</div>:<p className="mt-4 muted">No client stories yet. Create one above.</p>}
		<section className="mt-5 rounded-xl border border-white/10 p-4" aria-labelledby="client-story-comments-title">
			<header className="flex flex-wrap items-start justify-between gap-3"><div><h3 id="client-story-comments-title" className="font-semibold">Comment review</h3><p className="mt-1 text-xs muted">Comments remain private until approved. Only account email is shown to administrators.</p></div><button className="btn min-h-10 bg-white/5" type="button" onClick={()=>void loadComments()}>Refresh comments</button></header>
			{commentsError&&<p role="alert" className="mt-3 text-sm text-loss">{commentsError}</p>}
			{!commentsError&&!comments.length&&<p className="mt-3 text-sm muted">No testimonial comments are awaiting or have recently completed review.</p>}
			{comments.length>0&&<div className="mt-3 space-y-3">{comments.map(comment=><article key={comment.id} className="rounded-lg border border-white/10 bg-black/10 p-3">
				<div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs muted">{comment.user.email} · {comment.story.displayName} · {new Date(comment.createdAt).toLocaleString()}</p><span className="status-pill">{comment.status.replaceAll('_',' ')}</span></div>
				<p className="mt-2 whitespace-pre-wrap break-words text-sm">{comment.content}</p>
				{comment.status==='PENDING'&&<div className="mt-3 flex flex-wrap gap-2"><button className="btn min-h-10 bg-profit px-4 text-black" type="button" onClick={()=>void moderateComment(comment,'APPROVED')}>Approve</button><button className="btn min-h-10 bg-loss px-4" type="button" onClick={()=>void moderateComment(comment,'REJECTED')}>Reject</button></div>}
			</article>)}</div>}
		</section>
	</section>;
}

function ClientStoryEditor({story,users,onUpdate,onUpload,onRemoveImage,onDelete}:{story:Story;users:AdminUser[];onUpdate:(story:Story,payload:Record<string,unknown>)=>Promise<void>;onUpload:(story:Story,file:File)=>Promise<{imageReference:string;imageUrl:string;previousPhotoCleanupPending:boolean}>;onRemoveImage:(story:Story)=>Promise<void>;onDelete:(story:Story)=>Promise<void>}){
	const [displayName,setDisplayName]=useState(story.displayName);
	const [country,setCountry]=useState(story.country||'');
	const [cityOrRegion,setCityOrRegion]=useState(story.cityOrRegion||'');
	const [title,setTitle]=useState(story.title||'');
	const [quote,setQuote]=useState(story.quote);
	const [rating,setRating]=useState(story.rating?.toString()||'');
	const [imageReference,setImageReference]=useState(story.imageReference||'');
	const [userId,setUserId]=useState(story.userId||'');
	const [verifyIdentity,setVerifyIdentity]=useState(story.verifiedClient);
	const [withdrawalId,setWithdrawalId]=useState(story.verifiedWithdrawalId||'');
	const [consentConfirmed,setConsentConfirmed]=useState(story.consentConfirmed);
	const [showWithdrawalAmount,setShowWithdrawalAmount]=useState(story.showWithdrawalAmount);
	const [displayCurrency,setDisplayCurrency]=useState(story.displayCurrency||story.currency||'USD');
	const [adminNote,setAdminNote]=useState(story.adminNote||'');
	const [imageUrl,setImageUrl]=useState(story.imageUrl||'');
	const [imageFile,setImageFile]=useState<File|null>(null);
	const [imagePreview,setImagePreview]=useState('');
	const [imageBusy,setImageBusy]=useState(false);
	const [imageError,setImageError]=useState('');
	useEffect(()=>{
		if(!imageFile){setImagePreview('');return}
		const preview=URL.createObjectURL(imageFile);
		setImagePreview(preview);
		return()=>URL.revokeObjectURL(preview);
	},[imageFile]);
	const image=imagePreview||imageUrl||resolveClientStoryImage(imageReference||null);
	const verifiedWithdrawal=story.withdrawal?.id===withdrawalId&&story.withdrawal.status==='COMPLETED'&&story.withdrawal.type==='WITHDRAWAL'&&story.withdrawal.accountMode==='REAL'&&story.withdrawal.userId===userId;
	const canPublish=consentConfirmed&&Boolean(imageReference);
	const payload=()=>({displayName,country:country||null,cityOrRegion:cityOrRegion||null,title:title||null,quote,rating:rating?Number(rating):null,...(imageReference?{imageReference}:{}),userId:userId||null,verifyIdentity,withdrawalId:withdrawalId||null,consentConfirmed,showWithdrawalAmount,displayCurrency:showWithdrawalAmount?displayCurrency:null,adminNote:adminNote||null});
	async function uploadSelectedImage(){
		if(!imageFile||imageBusy)return;
		setImageBusy(true);setImageError('');
		try{const uploaded=await onUpload(story,imageFile);setImageReference(uploaded.imageReference);setImageUrl(uploaded.imageUrl);setImageFile(null)}
		catch(exception){setImageError(exception instanceof Error?exception.message:'Unable to upload this story photo.')}
		finally{setImageBusy(false)}
	}
	async function removeStoryImage(){
		if(imageBusy)return;
		setImageBusy(true);setImageError('');
		try{await onRemoveImage(story);setImageReference('');setImageUrl('');setImageFile(null)}
		catch(exception){setImageError(exception instanceof Error?exception.message:'Unable to remove this story photo.')}
		finally{setImageBusy(false)}
	}

	return <article className="rounded-lg border border-white/10 p-3 sm:p-4">
		<div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold">{story.displayName}</h3><p className="muted text-xs">{story.id} · {story.publicationStatus.replaceAll('_',' ')}</p></div><span className="status-pill">{story.publicationStatus.replaceAll('_',' ')}</span></div>
		{imageError&&<p role="alert" className="mt-2 text-sm text-loss">{imageError}</p>}
		<div className="mt-3 grid gap-3 sm:grid-cols-[120px_minmax(0,1fr)]">
			<div className="min-h-24 overflow-hidden rounded-md border border-white/10 bg-white/[0.03]">{image?<Image src={image} alt={`Draft story photo for ${story.displayName}`} width={240} height={240} className="h-32 w-full object-cover"/>:<div className="flex h-24 items-center justify-center gap-2 px-2 text-center text-xs muted"><ImageOff size={16}/><span>{story.imageReference?.startsWith('storage://')?'Storage image pending provider setup':'No supplied photo available'}</span></div>}</div>
			<div className="grid gap-2 sm:grid-cols-2"><label className="text-xs muted">Display name<input className="input mt-1 min-h-11" value={displayName} maxLength={120} onChange={event=>setDisplayName(event.target.value)}/></label><label className="text-xs muted">Optional title<input className="input mt-1 min-h-11" value={title} maxLength={120} onChange={event=>setTitle(event.target.value)}/></label><label className="text-xs muted">Country<input className="input mt-1 min-h-11" value={country} maxLength={80} onChange={event=>setCountry(event.target.value)}/></label><label className="text-xs muted">City or region<input className="input mt-1 min-h-11" value={cityOrRegion} maxLength={120} onChange={event=>setCityOrRegion(event.target.value)}/></label><label className="text-xs muted">Rating<select className="input mt-1 min-h-11" value={rating} onChange={event=>setRating(event.target.value)}><option value="">No rating</option>{[1,2,3,4,5].map(value=><option key={value} value={value}>{value} / 5</option>)}</select></label><div className="grid gap-2"><label className="text-xs muted">Story photo<input className="input mt-1 min-h-11" type="file" accept="image/jpeg,image/png,image/webp" onChange={event=>setImageFile(event.target.files?.[0]||null)}/></label><button className="btn min-h-11 justify-self-start bg-white/10" type="button" disabled={!imageFile||imageBusy} onClick={()=>void uploadSelectedImage()}>{imageBusy?'Uploading photo…':'Upload photo'}</button>{imageReference&&<button className="btn min-h-11 justify-self-start bg-white/5" type="button" disabled={imageBusy||story.publicationStatus==='PUBLISHED'||story.publicationStatus==='VERIFIED'} onClick={()=>void removeStoryImage()}>{imageBusy?'Updating photo…':'Remove photo'}</button>}</div></div>
		</div>
		<label className="mt-3 block text-xs muted">Quote<textarea className="input mt-1 min-h-28 resize-y" value={quote} maxLength={3000} onChange={event=>setQuote(event.target.value)}/></label>
		<div className="mt-3 grid gap-3 sm:grid-cols-2">
			<label className="text-xs muted">Linked account for identity review<select className="input mt-1 min-h-11" value={userId} onChange={event=>setUserId(event.target.value)}><option value="">Not linked</option>{users.map(user=><option key={user.id} value={user.id}>{user.name||user.email} · {user.email}</option>)}</select></label>
			<label className="text-xs muted">Completed real withdrawal ID<input className="input mt-1 min-h-11" value={withdrawalId} placeholder="Funding request ID" onChange={event=>setWithdrawalId(event.target.value)}/></label>
		</div>
		<div className="mt-3 grid gap-3 sm:grid-cols-2">
			<label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={verifyIdentity} onChange={event=>setVerifyIdentity(event.target.checked)}/><ShieldCheck size={15}/>Identity explicitly verified</label>
			<label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={consentConfirmed} onChange={event=>setConsentConfirmed(event.target.checked)}/><Check size={15}/>Publication consent recorded</label>
			<label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={showWithdrawalAmount} onChange={event=>setShowWithdrawalAmount(event.target.checked)}/>Display verified withdrawal amount</label>
			<label className="text-xs muted">Public currency<input className="input mt-1 min-h-11" value={displayCurrency} maxLength={3} onChange={event=>setDisplayCurrency(event.target.value.toUpperCase())} disabled={!showWithdrawalAmount}/></label>
		</div>
		<p className="mt-2 text-xs muted">{verifiedWithdrawal?`Verified withdrawal: ${story.withdrawal?.amount} ${story.withdrawal?.currency}`:'No matching completed real withdrawal is linked. No withdrawal amount can be displayed.'}</p>
		<label className="mt-3 block text-xs muted">Admin note<input className="input mt-1 min-h-11" value={adminNote} maxLength={1000} onChange={event=>setAdminNote(event.target.value)}/></label>
		{story.auditHistory.length>0&&<details className="mt-3"><summary className="min-h-11 cursor-pointer py-3 text-sm">Audit history ({story.auditHistory.length})</summary><div className="max-h-48 overflow-y-auto border-l border-white/10 pl-3">{story.auditHistory.map(event=><p className="py-2 text-xs muted" key={event.id}><b className="text-white">{event.action}</b> · {new Date(event.createdAt).toLocaleString()} · {event.actor?.email||'System'}</p>)}</div></details>}
		<div className="mt-3 flex flex-wrap gap-2">
			<button className="btn min-h-11 bg-white/10" type="button" onClick={()=>void onUpdate(story,payload())}>Save edits</button>
			<button className="btn min-h-11 bg-white/10" type="button" onClick={()=>void onUpdate(story,{...payload(),publicationStatus:'PENDING_VERIFICATION'})}>Request verification</button>
			<button className="btn min-h-11 bg-profit px-4 text-black disabled:opacity-40" type="button" disabled={!canPublish} onClick={()=>void onUpdate(story,{...payload(),publicationStatus:'PUBLISHED'})}>Approve publication</button>
			<button className="btn min-h-11 bg-loss px-4" type="button" onClick={()=>void onUpdate(story,{...payload(),publicationStatus:'REJECTED'})}>Reject</button>
			<button className="btn min-h-11 bg-white/5" type="button" onClick={()=>void onUpdate(story,{...payload(),publicationStatus:'ARCHIVED'})}>Archive</button>
			<button className="btn min-h-11 bg-white/5" type="button" onClick={()=>void onDelete(story)}><Trash2 size={14}/>Move to Deleted Items</button>
		</div>
	</article>;
}
