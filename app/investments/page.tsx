import {redirect} from 'next/navigation';
import InvestmentExperience from '@/components/InvestmentExperience';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';

export default async function InvestmentsPage(){
 let user:Awaited<ReturnType<typeof requireUser>>;
 try{
  user=await requireUser();
 }catch(error){
  if(error instanceof Error&&error.message==='UNAUTHORIZED')redirect('/login?callbackUrl=%2Finvestments');
  throw error;
 }
 const currentUser=await db.user.findUnique({where:{id:user.id},select:{status:true,accountMode:true}});
 if(!currentUser||currentUser.status!=='ACTIVE')redirect('/login');
 if(user.accountMode!==currentUser.accountMode)redirect('/dashboard');
 return <div data-section="investments"><InvestmentExperience/></div>;
}
