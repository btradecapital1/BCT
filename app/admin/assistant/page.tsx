import {redirect} from 'next/navigation';
import AdminNav from '@/components/AdminNav';
import AureviaAiActivityPanel from '@/components/AureviaAiActivityPanel';
import {requireAdmin} from '@/lib/auth';

export default async function AdminAssistantPage(){
	try{await requireAdmin()}catch{redirect('/admin/login')}
	return <><AdminNav/><main className="account-page"><header className="account-heading"><div><span className="account-kicker">SERVICE &amp; SYSTEM</span><h1>BtradeCapital AI activity</h1><p>Review redacted assistant activity and Nuance Live usage.</p></div></header><AureviaAiActivityPanel/></main></>;
}
