import {getServerSession} from 'next-auth';
import {redirect} from 'next/navigation';
import {authOptions} from '@/lib/auth-options';
import FinancialReviewQueue from '@/components/FinancialReviewQueue';

export default async function AdminReviewsPage(){
	const session=await getServerSession(authOptions);
	if(!session?.user?.id)redirect('/admin/login');
	if(session.user.role==='ADMIN')return <FinancialReviewQueue/>;
	if(session.user.role==='REVIEWER')return <main className="account-page admin-scope"><section className="card p-6"><h1 className="text-xl font-semibold">Administrator review required</h1><p className="mt-2 text-sm muted">Financial requests are managed by BtradeCapital’s single authorized administrator.</p></section></main>;
	redirect('/dashboard');
}
