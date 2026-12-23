import {Eye} from 'lucide-react';

type Props={count:number|null;compact?:boolean;featured?:boolean};

export default function ClientStoryVerifiedViews({count,compact=false,featured=false}:Props){
	const formatted=count===null?'Unavailable':count.toLocaleString();
	return <p className={`client-story-verified-views${featured?' client-story-verified-views--featured':''}`} aria-label={count===null?'Tracked view total unavailable':`${formatted} tracked views across all client testimonials`}>
		<Eye size={featured?18:12} aria-hidden="true"/>
		<strong>{formatted}</strong>
		<span>{compact?'tracked views':featured?'tracked views across all client testimonials':'tracked testimonial views'}</span>
	</p>;
}
