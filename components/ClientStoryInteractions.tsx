'use client';

import {type FormEvent,useState} from 'react';
import Link from 'next/link';
import {Heart,MessageCircle,Send} from 'lucide-react';

type Comment={id:string;content:string;createdAt:string;authorLabel:string;status?:'PENDING'|'APPROVED'|'REJECTED';canDelete?:boolean};
type Props={
	storyId:string;
	likeCount:number|null;
	commentCount:number|null;
	likedByCurrentUser:boolean|null;
	interactionsAvailable:boolean;
	signedIn:boolean;
};

export default function ClientStoryInteractions({
	storyId,likeCount:initialLikeCount,commentCount:initialCommentCount,
	likedByCurrentUser:initialLiked,interactionsAvailable,signedIn,
}:Props){
	const [likeCount,setLikeCount]=useState(initialLikeCount);
	const [liked,setLiked]=useState(initialLiked);
	const [commentCount,setCommentCount]=useState(initialCommentCount);
	const [comments,setComments]=useState<Comment[]>([]);
	const [commentsOpen,setCommentsOpen]=useState(false);
	const [commentsLoaded,setCommentsLoaded]=useState(false);
	const [comment,setComment]=useState('');
	const [likeBusy,setLikeBusy]=useState(false);
	const [loadingComments,setLoadingComments]=useState(false);
	const [savingComment,setSavingComment]=useState(false);
	const [deletingCommentId,setDeletingCommentId]=useState('');
	const [error,setError]=useState('');
	const [notice,setNotice]=useState('');

	async function toggleLike(){
		if(!signedIn||!interactionsAvailable||liked===null||likeBusy)return;
		setLikeBusy(true);setError('');setNotice('');
		try{
			const response=await fetch(liked
				?`/api/interactions/like?storyId=${encodeURIComponent(storyId)}`
				:'/api/interactions/like',{
				method:liked?'DELETE':'POST',
				headers:{'content-type':'application/json'},
				...(liked?{body:undefined}:{body:JSON.stringify({storyId})}),
			});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to update this like.');
			setLikeCount(result.likeCount);
			setLiked(result.liked);
			setNotice(liked?'Like removed.':'You liked this story.');
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to update this like.');}
		finally{setLikeBusy(false);}
	}

	async function loadComments(){
		setCommentsOpen(true);
		if(commentsLoaded||loadingComments)return;
		setLoadingComments(true);setError('');
		try{
			const response=await fetch(`/api/interactions/comments?storyId=${encodeURIComponent(storyId)}`,{cache:'no-store'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to load comments.');
			setComments(result.comments);setCommentCount(result.commentCount);setCommentsLoaded(true);
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to load comments.');}
		finally{setLoadingComments(false);}
	}

	async function submitComment(event:FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!signedIn||!comment.trim()||savingComment)return;
		setSavingComment(true);setError('');setNotice('');
		try{
			const response=await fetch('/api/interactions/comments',{
				method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({storyId,content:comment}),
			});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to submit your comment.');
			setComments(previous=>[result.comment,...previous]);
			setCommentCount(result.commentCount);
			setComment('');
			setNotice(result.message||'Your comment was submitted for administrator review.');
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to submit your comment.');}
		finally{setSavingComment(false);}
	}

	async function deleteComment(item:Comment){
		if(!item.canDelete||deletingCommentId)return;
		setDeletingCommentId(item.id);setError('');setNotice('');
		try{
			const response=await fetch(`/api/interactions/comments/${encodeURIComponent(item.id)}`,{method:'DELETE'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to delete your comment.');
			setComments(previous=>previous.filter(commentItem=>commentItem.id!==item.id));
			setCommentCount(result.commentCount);
			setNotice('Your comment was deleted.');
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to delete your comment.');}
		finally{setDeletingCommentId('');}
	}

	return <div className="client-story-interactions">
		<div className="client-story-interaction-actions">
			{signedIn
				?<button className={`client-story-like${liked?' is-liked':''}`} type="button" onClick={()=>void toggleLike()} disabled={!interactionsAvailable||liked===null||likeBusy} aria-pressed={liked===true} aria-busy={likeBusy}>
					<Heart size={16} aria-hidden="true"/><span>{likeBusy?'Saving…':liked?'Liked':'Like'}</span><b>{likeCount===null?'—':likeCount.toLocaleString()}</b>
				</button>
				:<Link className="client-story-like" href="/login"><Heart size={16} aria-hidden="true"/><span>Sign in to like</span><b>{likeCount===null?'—':likeCount.toLocaleString()}</b></Link>}
			<button className="client-story-comment-toggle" type="button" onClick={()=>commentsOpen?setCommentsOpen(false):void loadComments()} disabled={!interactionsAvailable}>
				<MessageCircle size={16} aria-hidden="true"/><span>{commentsOpen?'Hide comments':'Comments'}</span><b>{commentCount===null?'—':commentCount.toLocaleString()}</b>
			</button>
		</div>
		{!interactionsAvailable&&<p className="client-story-interaction-message" role="status">Likes and comments are unavailable until the database interaction migration is applied.</p>}
		{notice&&!commentsOpen&&<p className="client-story-interaction-message" role="status">{notice}</p>}
		{commentsOpen&&interactionsAvailable&&<section className="client-story-comments" aria-label="Approved testimonial comments">
			{error&&<p className="client-story-interaction-message" role="alert">{error}</p>}
			{loadingComments&&<p className="client-story-comments-empty" role="status">Loading comments…</p>}
			{commentsLoaded&&!comments.length&&<p className="client-story-comments-empty">No approved comments yet.</p>}
			{comments.map(item=><article key={item.id} className="client-story-comment">
				<div><b>{item.authorLabel}</b><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString()}</time></div>
				{item.status&&item.status!=='APPROVED'&&<small>{item.status==='PENDING'?'Pending review':'Not approved'}</small>}
				<p>{item.content}</p>
				{item.canDelete&&<button type="button" onClick={()=>void deleteComment(item)} disabled={Boolean(deletingCommentId)} aria-label="Delete your comment">{deletingCommentId===item.id?'Deleting…':'Delete'}</button>}
			</article>)}
			{signedIn
				?<form className="client-story-comment-form" onSubmit={event=>void submitComment(event)}>
					<label className="sr-only" htmlFor={`client-story-comment-${storyId}`}>Write a comment</label>
					<textarea id={`client-story-comment-${storyId}`} maxLength={1000} value={comment} onChange={event=>setComment(event.target.value)} placeholder="Share a respectful comment…" required/>
					<button type="submit" disabled={savingComment||loadingComments||!comment.trim()} aria-busy={savingComment}><Send size={14}/><span>{savingComment?'Submitting…':'Submit for review'}</span></button>
				</form>
				:<p className="client-story-comments-empty"><Link href="/login">Sign in</Link> to leave a comment. Comments are reviewed before appearing publicly.</p>}
			{notice&&<p className="client-story-interaction-message" role="status">{notice}</p>}
		</section>}
		{error&&!commentsOpen&&<p className="client-story-interaction-message" role="alert">{error}</p>}
	</div>;
}
