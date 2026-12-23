'use client';

import {useEffect,useRef} from 'react';

type Props={storyId:string};

export default function ClientStoryViewTracker({storyId}:Props){
	const marker=useRef<HTMLSpanElement>(null);

	useEffect(()=>{
		const target=marker.current?.closest('article');
		if(!target)return;
		const observer=new IntersectionObserver(entries=>{
			if(!entries.some(entry=>entry.isIntersecting&&entry.intersectionRatio>=0.5))return;
			observer.disconnect();
			void fetch(`/api/client-stories/${encodeURIComponent(storyId)}/engagement`,{method:'POST',keepalive:true}).then(response=>{
				if(!response.ok)console.error('Client story view tracking failed.',response.status);
			}).catch(error=>console.error('Client story view tracking failed.',error instanceof Error?error.name:'UnknownError'));
		},{threshold:0.5});
		observer.observe(target);
		return()=>observer.disconnect();
	},[storyId]);

	return <span ref={marker} className="client-story-view-tracker" aria-hidden="true"/>;
}
