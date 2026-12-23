import {redirect} from 'next/navigation';
import DeleteStationExperience from '@/components/DeleteStationExperience';
import {requireUser} from '@/lib/auth';

export default async function DeleteStationPage(){
	try{await requireUser()}catch{redirect('/login?callbackUrl=%2Fdeleted-items')}
	return <DeleteStationExperience/>;
}
