import HomePage from '@/components/HomePage';

export const metadata={
	title:'BtradeCapital',
	description:'BtradeCapital — a secure, account-first digital markets platform',
	other:{
		'trustpilot-one-time-domain-verification-id':'9572e3af-b67d-46e6-8d30-a28073b39478',
	},
};

export default function Home(){
	return <div data-section="home"><HomePage/></div>;
}
