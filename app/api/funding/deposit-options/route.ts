import {NextResponse} from 'next/server';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {readBankDepositInstructions} from '@/lib/bank-deposit-instructions';
import {validateCryptoReceivingAddress} from '@/lib/crypto-deposit';

export const dynamic='force-dynamic';

export async function GET(){
	try{
		const user=await requireUser();
		const account=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,depositEnabled:true}});
		if(!account||account.status!=='ACTIVE')return NextResponse.json({error:'Wallet account is unavailable.'},{status:403});
		if(account.accountMode!=='REAL'||!account.depositEnabled)return NextResponse.json({error:'Deposits are not available for this account.'},{status:403});
		const [bank,cryptoAddresses]=await Promise.all([
			readBankDepositInstructions(key=>db.systemSetting.findUnique({where:{key},select:{value:true}})),
			db.cryptoDepositAddress.findMany({where:{status:'ACTIVE'},orderBy:[{asset:'asc'},{network:'asc'},{displayName:'asc'}],select:{id:true,asset:true,network:true,address:true,memo:true,displayName:true,instructions:true,minimumAmount:true,requiredConfirmations:true,uniqueMemoRequired:true}}),
		]);
		const crypto=cryptoAddresses.filter(address=>{
			const invalidAddress=validateCryptoReceivingAddress(address.asset,address.network,address.address);
			if(invalidAddress){
				console.error('[deposit-options] Configured crypto destination failed validation.',{id:address.id});
				return false;
			}
			return true;
		});
		return NextResponse.json({currency:'USD',bank:bank?.enabled?bank:null,crypto},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		console.error('[deposit-options] Unable to load configured deposit destinations.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Configured deposit destinations are temporarily unavailable.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
