import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {authFailureStatus,requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {DISPLAY_CURRENCIES,currencyForCountry,isDisplayCurrencyMode} from '@/lib/display-currency';
import {detectRequestCountry} from '@/lib/currency-location';

const schema=z.discriminatedUnion('mode',[
	z.object({mode:z.literal('AUTO')}),
	z.object({mode:z.literal('MANUAL'),currency:z.enum(DISPLAY_CURRENCIES)}),
]).or(z.object({currency:z.enum(DISPLAY_CURRENCIES)}));
const privateHeaders={'Cache-Control':'private, no-store'};

function readCookie(request:Request,name:string){
	for(const cookie of request.headers.get('cookie')?.split(';')||[]){
		const separator=cookie.indexOf('=');
		if(separator<0||cookie.slice(0,separator).trim()!==name)continue;
		try{return decodeURIComponent(cookie.slice(separator+1).trim())}catch{return null}
	}
	return null;
}

function preferenceResponse(data:{currency:string;mode:'AUTO'|'MANUAL';country:string|null},persistGuestPreference=true){
	const response=NextResponse.json(data,{headers:privateHeaders});
	if(persistGuestPreference){
		const options={path:'/',maxAge:60*60*24*365,sameSite:'lax' as const,httpOnly:false,secure:process.env.NODE_ENV==='production'};
		response.cookies.set('aurevia-display-currency-mode',data.mode,options);
		response.cookies.set('aurevia-display-currency',data.currency,options);
	}
	return response;
}

export async function GET(request:Request){
	try{
		const country=await detectRequestCountry(request);
		let user:Awaited<ReturnType<typeof requireUser>>|null=null;
		try{user=await requireUser()}
		catch(error){
			const authStatus=authFailureStatus(error);
			if(authStatus===403)return NextResponse.json({error:'Forbidden'},{status:403,headers:privateHeaders});
			if(authStatus!==401)throw error;
		}
		if(!user){
			const cookieMode=readCookie(request,'aurevia-display-currency-mode');
			const mode=isDisplayCurrencyMode(cookieMode)?cookieMode:'AUTO';
			const cookieCurrency=readCookie(request,'aurevia-display-currency');
			const currency=mode==='MANUAL'&&DISPLAY_CURRENCIES.includes(cookieCurrency as typeof DISPLAY_CURRENCIES[number])
				?cookieCurrency!
				:currencyForCountry(country);
			return preferenceResponse({currency,mode,country});
		}
		const preference=await db.user.findUniqueOrThrow({where:{id:user.id},select:{preferredDisplayCurrency:true,displayCurrencyMode:true}});
		const mode=isDisplayCurrencyMode(preference.displayCurrencyMode)?preference.displayCurrencyMode:'AUTO';
		const currency=mode==='AUTO'?currencyForCountry(country):preference.preferredDisplayCurrency;
		return preferenceResponse({currency,mode,country},!user);
	}catch(error){
		const authStatus=authFailureStatus(error);
		if(authStatus===401||authStatus===403)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus,headers:privateHeaders});
		return NextResponse.json({error:'Display currency preference is unavailable.'},{status:503,headers:privateHeaders});
	}
}

export async function PATCH(request:Request){
	try{
		const input=schema.parse(await request.json());
		const country=await detectRequestCountry(request);
		const mode='mode' in input?input.mode:'MANUAL';
		const currency=mode==='AUTO'?currencyForCountry(country):('currency' in input?input.currency:undefined);
		if(!currency)return NextResponse.json({error:'Choose a supported display currency.'},{status:400,headers:privateHeaders});
		let user:Awaited<ReturnType<typeof requireUser>>|null=null;
		try{user=await requireUser()}
		catch(error){
			const authStatus=authFailureStatus(error);
			if(authStatus===403)return NextResponse.json({error:'Forbidden'},{status:403,headers:privateHeaders});
			if(authStatus!==401)throw error;
		}
		if(user)await db.$transaction(async tx=>{
			const current=await tx.user.findUniqueOrThrow({where:{id:user.id},select:{preferredDisplayCurrency:true,displayCurrencyMode:true}});
			if(current.preferredDisplayCurrency===currency&&current.displayCurrencyMode===mode)return;
			await tx.user.update({where:{id:user.id},data:{preferredDisplayCurrency:currency,displayCurrencyMode:mode}});
			await tx.auditLog.create({data:{actorId:user.id,action:'DISPLAY_CURRENCY_CHANGED',entity:'USER',entityId:user.id,metadata:{previousCurrency:current.preferredDisplayCurrency,newCurrency:currency,previousMode:current.displayCurrencyMode,newMode:mode,ledgerChanged:false}}});
		});
		return preferenceResponse({currency,mode,country},!user);
	}catch(error){
		if(error instanceof ZodError)return NextResponse.json({error:'Choose one of the supported display currencies.'},{status:400,headers:privateHeaders});
		const authStatus=authFailureStatus(error);
		if(authStatus===401||authStatus===403)return NextResponse.json({error:authStatus===401?'Unauthorized':'Forbidden'},{status:authStatus,headers:privateHeaders});
		return NextResponse.json({error:'Unable to save display currency preference.'},{status:503,headers:privateHeaders});
	}
}
