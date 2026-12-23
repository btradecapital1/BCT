'use client';

import {useEffect,useState} from 'react';
import Link from 'next/link';
import {ArrowUpRight} from 'lucide-react';
import {useSession} from 'next-auth/react';
import ClientStoryInteractions from '@/components/ClientStoryInteractions';
import ClientStoryPortrait from '@/components/ClientStoryPortrait';
import ClientStoryRating from '@/components/ClientStoryRating';
import ClientStoryVerifiedViews from '@/components/ClientStoryVerifiedViews';
import ClientStoryViewCount from '@/components/ClientStoryViewCount';
import ClientStoryViewTracker from '@/components/ClientStoryViewTracker';

type ClientStory={
	id:string;
	displayName:string;
	country:string|null;
	cityOrRegion:string|null;
	title?:string|null;
	quote:string;
	imageUrl:string|null;
	rating?:number|null;
	viewCount?:number|null;
	likeCount?:number|null;
	commentCount?:number|null;
	likedByCurrentUser?:boolean|null;
	interactionsAvailable?:boolean;
	verifiedClientStory?:boolean;
	withdrawalAmount?:string;
	currency?:string;
};

export default function ClientStoryShowcase(){
	const {status,data:session}=useSession();
	const [stories,setStories]=useState<ClientStory[]>([]);
	const [loading,setLoading]=useState(true);
	const [error,setError]=useState('');
	const [reloadKey,setReloadKey]=useState(0);

	useEffect(()=>{
		let active=true;
		setLoading(true);
		setError('');
		void fetch('/api/client-stories',{cache:'no-store'}).then(async response=>{
			const result=await response.json();
			if(!response.ok)throw new Error(typeof result?.error==='string'?result.error:'Stories unavailable');
			if(!active)return;
			const list:ClientStory[]=Array.isArray(result)?result:[];
			setStories(list);
			setError('');
		}).catch(exception=>{
			if(active)setError(exception instanceof Error?exception.message:'Stories unavailable.');
		}).finally(()=>{if(active)setLoading(false)});
		return ()=>{active=false};
	},[reloadKey]);

	const totalViews=stories.length&&stories.every(story=>typeof story.viewCount==='number')
		?stories.reduce((total,story)=>total+(story.viewCount||0),0)
		:null;
	const signedIn=status==='authenticated'&&session?.user?.role==='USER';

	return (
		<section
			className="home-section client-stories-rotator"
			aria-labelledby="client-stories-heading"
		>
			<div className="section-heading">
				<div>
					<p className="eyebrow">CUSTOMER EXPERIENCES</p>
					<h2 id="client-stories-heading">Investment testimonials</h2>
					<p className="section-intro">Published customer experiences, shared with consent.</p>
					<ClientStoryVerifiedViews count={totalViews}/>
				</div>
				<Link className="text-link" href="/client-stories">View all stories <ArrowUpRight size={14}/></Link>
			</div>

			{loading&&<p className="client-stories-empty text-sm" role="status">Loading customer stories…</p>}
			{!loading&&error&&<div className="client-stories-empty flex flex-wrap items-center gap-3 text-sm" role="alert"><span>{error}</span><button type="button" className="btn min-h-10 bg-white/10" onClick={()=>setReloadKey(value=>value+1)}>Retry stories</button></div>}

			{!loading&&!error&&stories.length>0&&(
				<div className="client-testimonials-grid client-story-home-gallery" role="region" aria-label="Customer testimonials">
					{stories.slice(0,3).map(story=>(
						<article key={story.id} className="client-testimonial-card">
							<ClientStoryViewTracker storyId={story.id}/>
							<ClientStoryPortrait image={story.imageUrl} name={story.displayName}/>
							<div className="client-testimonial-person">
								<div className="client-testimonial-person-copy">
									<h2>{story.displayName}</h2>
									{(story.cityOrRegion||story.country)&&<p>{[story.cityOrRegion,story.country].filter(Boolean).join(', ')}</p>}
								</div>
								<span className={`client-testimonial-badge ${story.verifiedClientStory?'is-verified':''}`}>{story.verifiedClientStory?'Verified story':'Published testimonial'}</span>
							</div>
							<div className="client-testimonial-copy">
								{story.title&&<h3>{story.title}</h3>}
								<ClientStoryRating rating={story.rating} className="client-story-rating"/>
								<ClientStoryViewCount count={story.viewCount??null} className="client-story-view-count"/>
								<blockquote>{story.quote}</blockquote>
							</div>
							{story.withdrawalAmount&&<p className="client-testimonial-detail">Verified withdrawal · {Number(story.withdrawalAmount).toLocaleString()} {story.currency}</p>}
							<ClientStoryInteractions
								storyId={story.id}
								likeCount={story.likeCount??null}
								commentCount={story.commentCount??null}
								likedByCurrentUser={story.likedByCurrentUser??null}
								interactionsAvailable={Boolean(story.interactionsAvailable)}
								signedIn={signedIn}
							/>
						</article>
					))}
				</div>
			)}

			{!loading&&!error&&!stories.length&&(
				<div className="client-stories-empty card p-6">
					<p className="eyebrow">CONSENT-FIRST PUBLICATION</p>
					<p className="mt-3 max-w-2xl text-sm leading-7 muted">
						No published client stories yet. Approved, consented profiles will appear here automatically.
					</p>
				</div>
			)}
		</section>
	);
}
