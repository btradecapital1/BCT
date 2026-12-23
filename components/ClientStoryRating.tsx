import {Star} from 'lucide-react';

type Props={rating:number|null|undefined;className:string;size?:number};

export default function ClientStoryRating({rating,className,size=14}:Props){
	if(rating===null||rating===undefined||!Number.isInteger(rating)||rating<1||rating>5)return null;
	return <p className={className} aria-label={`Rated ${rating} out of 5`}>
		{Array.from({length:5},(_,index)=><Star key={index} size={size} fill={index<rating?'currentColor':'none'} aria-hidden="true" className={index<rating?'client-story-rating-star':'client-story-rating-star client-story-rating-star--unfilled'}/>)}
		<span aria-hidden="true">{rating}/5</span>
	</p>;
}
