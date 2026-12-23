import {NextResponse} from 'next/server';
import {AccountMode,InvestmentStatus,Prisma} from '@prisma/client';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {balance} from '@/lib/ledger';
import {getUserActivity} from '@/lib/activity';
import {getAccountTier,getTierProfileRequirements} from '@/lib/production-policy';
import {synchronizeCompletedProfileTier} from '@/lib/tier-progression';
import {jsonSafe} from '@/lib/serializers';
import {filterSupportedMarketAssets} from '@/lib/live-market';
import {removeSimulatedLabels} from '@/lib/display-copy';
import {LEGACY_EXTERNAL_PROVIDER} from '@/lib/bitcoin-funding';
import {getWalletBackedPaperInstrumentIds} from '@/lib/paper-ledger-reconciliation';
import {optionalDashboardData} from '@/lib/dashboard-data';

export const dynamic='force-dynamic';

export async function GET(){
  try{
    const user=await requireUser();
    const currentUser=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true}});
    if(!currentUser||currentUser.status!=='ACTIVE')return NextResponse.json({error:'Unauthorized'},{status:401});
    const mode:AccountMode=currentUser.accountMode;
    const partialData={partial:false};
    const [account,positions,orders,investments,notifications,profile,kyc,verificationDocuments,marketInstruments]=await Promise.all([
      optionalDashboardData('ledger account',()=>db.ledgerAccount.findUnique({where:{code:`USER:${user.id}:${mode}:USD`},select:{id:true}}),null,partialData),
      optionalDashboardData('positions',()=>db.position.findMany({where:{userId:user.id,accountMode:mode,status:'OPEN'},include:{instrument:true},orderBy:{openedAt:'desc'},take:8}),[],partialData),
      optionalDashboardData('orders',()=>db.order.findMany({where:{userId:user.id,accountMode:mode},include:{instrument:{select:{symbol:true,name:true}}},orderBy:{createdAt:'desc'},take:8}),[],partialData),
      mode===AccountMode.REAL?optionalDashboardData('investments',()=>db.investmentRequest.findMany({where:{userId:user.id,accountMode:mode},include:{opportunity:{select:{title:true,category:true,riskLevel:true,assetSymbol:true,targetReturnPercent:true,durationDays:true}}},orderBy:{requestedAt:'desc'},take:6}),[],partialData):Promise.resolve([]),
      optionalDashboardData('notifications',()=>db.notification.findMany({where:{userId:user.id,archivedAt:null,OR:[{accountMode:mode},{accountMode:null}]},orderBy:{createdAt:'desc'},take:6}),[],partialData),
      optionalDashboardData('profile',()=>db.$transaction(async tx=>{await synchronizeCompletedProfileTier(tx,user.id);return tx.user.findUnique({where:{id:user.id},select:{id:true,aureviaExchangeId:true,email:true,name:true,avatarKey:true,role:true,status:true,accountMode:true,approvedTier:true,kycStatus:true,verifiedAt:true,phoneVerified:true,phone:true,country:true,createdAt:true}})}),null,partialData),
      mode===AccountMode.REAL?optionalDashboardData('KYC profile',()=>db.kycProfile.findUnique({where:{userId:user.id},select:{submittedAt:true}}),null,partialData):Promise.resolve(null),
      mode===AccountMode.REAL?optionalDashboardData('verification documents',()=>db.kycDocument.count({where:{userId:user.id,kind:'IDENTITY_DOCUMENT',status:'APPROVED'}}),0,partialData):Promise.resolve(0),
      optionalDashboardData('market instruments',()=>db.instrument.findMany({where:{enabled:true},orderBy:{symbol:'asc'},take:12}),[],partialData),
    ]);
    const validPositions=positions.filter(position=>!!position.instrument);
    const validOrders=orders.filter(order=>!!order.instrument);
    const walletBackedPaperInstrumentIds=mode===AccountMode.REAL&&validPositions.some(position=>position.providerName===LEGACY_EXTERNAL_PROVIDER)
      ?await getWalletBackedPaperInstrumentIds(db,user.id)
      :new Set<string>();
    const valuationPositions=mode===AccountMode.REAL
      ?validPositions.filter(position=>position.providerName!==LEGACY_EXTERNAL_PROVIDER||walletBackedPaperInstrumentIds.has(position.instrumentId))
      :validPositions;
    const unreconciledPaperPositionCount=validPositions.filter(position=>position.providerName===LEGACY_EXTERNAL_PROVIDER&&!walletBackedPaperInstrumentIds.has(position.instrumentId)).length;
    const validInvestments=investments.filter(investment=>!!investment.opportunity);
    const supportedMarketInstruments=filterSupportedMarketAssets(marketInstruments);
    const cash=account?await optionalDashboardData('ledger balance',()=>balance(db,account.id),null,partialData):null;
    const positionValue=valuationPositions.length===0?new Prisma.Decimal(0):null;
    const invested=validInvestments.filter(i=>[InvestmentStatus.PENDING_APPROVAL,InvestmentStatus.APPROVED,InvestmentStatus.ACTIVE,InvestmentStatus.PAUSED,InvestmentStatus.COMPLETED].some(status=>status===i.status)).reduce((sum,i)=>sum.plus(i.amount),new Prisma.Decimal(0));
    const unrealized=valuationPositions.length===0?new Prisma.Decimal(0):null;
    const activity=await optionalDashboardData('recent activity',()=>getUserActivity(user.id,mode,'all',8),{items:[],total:0,hasMore:false,cursor:null},partialData);
    const recentActivity=activity.items.map(item=>({id:item.id,category:item.category,action:item.action,timestamp:item.timestamp,asset:item.asset,amount:item.amount,status:item.status,source:item.sourceLabel,pnl:item.pnl,adminInitiated:item.adminInitiated,link:item.link}));
    const displayNotifications=notifications.map(notification=>({...notification,title:removeSimulatedLabels(notification.title),message:removeSimulatedLabels(notification.message)}));
    const profileRequirements=profile?getTierProfileRequirements(profile):null;
    const tier=getAccountTier({accountMode:mode,kycStatus:mode===AccountMode.REAL?profile?.kycStatus||'PENDING':'PENDING',verificationDocuments,verificationSubmitted:mode===AccountMode.REAL&&!!kyc?.submittedAt,phoneVerified:mode===AccountMode.REAL&&!!profile?.phoneVerified,profileComplete:profileRequirements?.profileComplete??false,approvedTier:profile?.approvedTier});
    const safeProfile={id:user.id,aureviaExchangeId:profile?.aureviaExchangeId??null,email:profile?.email??user.email??null,name:profile?.name??user.name??null,hasAvatar:!!profile?.avatarKey,role:profile?.role??user.role??'USER',status:profile?.status??null,accountMode:mode,approvedTier:mode===AccountMode.REAL?profile?.approvedTier??null:null,kycStatus:mode===AccountMode.REAL?profile?.kycStatus??null:null,verifiedAt:mode===AccountMode.REAL?profile?.verifiedAt??null:null,phoneVerified:mode===AccountMode.REAL?profile?.phoneVerified??false:false,phone:mode===AccountMode.REAL?profile?.phone??null:null,country:mode===AccountMode.REAL?profile?.country??null:null,createdAt:profile?.createdAt??null,profileRequirements,tier:tier.label,...tier};
    const customerOrders=validOrders.map(order=>{
      const customerOrder={...order};
      if(order.reconciliationStatus==='RECONCILIATION_REQUIRED'){
        Reflect.set(customerOrder,'status','REQUIRES_REVIEW');
        Reflect.set(customerOrder,'reviewRequired',true);
      }
      for(const field of ['providerName','providerAccountId','providerOrderId','providerClientOrderId','providerStatus','providerAcceptedAt','providerUpdatedAt','providerReservedAmount','reconciliationStatus','reconciledAt','idempotencyKey'])Reflect.deleteProperty(customerOrder,field);
      return customerOrder;
    });
    const customerPositions=validPositions.map(position=>({...position,providerName:undefined}));
    return NextResponse.json(jsonSafe({accountMode:mode,cash,financialDataAvailable:cash!==null,positionValue,invested,unrealized,portfolioValue:cash&&positionValue!==null?cash.plus(positionValue).plus(invested):null,usesInternalPriceMarks:false,openOrders:validOrders.filter(o=>o.status==='OPEN').length,activePositions:validPositions.length,unreconciledPaperPositionCount,partialData:partialData.partial,activity:recentActivity,orders:customerOrders,positions:customerPositions,investments:validInvestments,notifications:displayNotifications,profile:safeProfile,marketInstruments:supportedMarketInstruments.map(i=>({id:i.id,symbol:i.symbol,name:i.name}))}),{headers:{'Cache-Control':'private, no-store'}});
  }catch(error){
    const unauthorized=error instanceof Error&&error.message==='UNAUTHORIZED';
    if(!unauthorized)console.error('[dashboard] Request failed',{errorType:error instanceof Error?error.name:'UnknownError'});
    return NextResponse.json({error:unauthorized?'Unauthorized':'Dashboard data is temporarily unavailable. Please try again shortly.'},{status:unauthorized?401:503,headers:{'Cache-Control':'private, no-store'}});
  }
}
