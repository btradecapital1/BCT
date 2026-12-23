'use client';

import Nav from '@/components/Nav';
import NewsFeedPanel from '@/components/NewsFeedPanel';
import PublicResourceLinks from '@/components/PublicResourceLinks';
import {MonitorPlay} from 'lucide-react';

export default function NewsPage(){
	return <>
		<Nav/>
		<main className="account-page news-editorial-page">
			<header className="news-editorial-heading">
				<div><span className="account-kicker">AUREVIA · MARKET BRIEFING</span><h1>BtradeCapital TV &amp; News</h1></div>
				<div className="news-editorial-mark" aria-hidden="true"><MonitorPlay size={26}/><span>AUREVIA<br/>TV</span></div>
			</header>
			<NewsFeedPanel/>
			<PublicResourceLinks placement="NEWS_UPDATES"/>
		</main>
	</>;
}
