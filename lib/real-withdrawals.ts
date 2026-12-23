import {AccountMode,EntryType,Prisma,PrismaClient} from '@prisma/client';
import {getRealWalletReservations} from '@/lib/real-wallet-reservations';

type TransactionClient=PrismaClient|Prisma.TransactionClient;

export function calculateRealWithdrawableBalance(input:{
	ledgerBalance:Prisma.Decimal|string|number;
	pendingWithdrawals:Prisma.Decimal|string|number;
	nonWithdrawableEarnings?:Prisma.Decimal|string|number;
}){
	return Prisma.Decimal.max(0,new Prisma.Decimal(input.ledgerBalance)
		.minus(input.nonWithdrawableEarnings??0)
		.minus(input.pendingWithdrawals));
}

export async function getRealWithdrawableBalance(tx:TransactionClient,userId:string,ledgerBalance:Prisma.Decimal,excludePendingRequestId?:string){
	const [reservations,legacyEarnings]=await Promise.all([
		getRealWalletReservations(tx,userId,'USD',undefined,excludePendingRequestId),
		tx.ledgerTransaction.findMany({
			where:{
				accountMode:AccountMode.REAL,
				OR:[
					{
						reference:{startsWith:'REAL:SIMULATED_TRADE:SELL:'},
						entries:{
							some:{type:EntryType.CREDIT,account:{is:{code:`USER:${userId}:REAL:USD`}}},
							none:{type:EntryType.CREDIT,account:{is:{code:'SYSTEM:REAL:SIMULATED_TRADING_EARNINGS:USD'}}},
						},
					},
					{
						reference:{endsWith:':EARNINGS'},
						entries:{some:{type:EntryType.CREDIT,account:{is:{code:`USER:${userId}:REAL:USD`}}}},
					},
				],
			},
			select:{
				entries:{
					where:{type:EntryType.DEBIT,account:{is:{code:'SYSTEM:REAL:TREASURY:USD'}}},
					select:{amount:true},
				},
			},
		}),
	]);
	if(reservations.unboundedBuyReservation)return new Prisma.Decimal(0);
	const nonWithdrawableEarnings=legacyEarnings.reduce((total,transaction)=>
		total.plus(transaction.entries.reduce((debits,entry)=>debits.plus(entry.amount),new Prisma.Decimal(0))),
	new Prisma.Decimal(0));
	return calculateRealWithdrawableBalance({
		ledgerBalance:new Prisma.Decimal(ledgerBalance).minus(reservations.buy).minus(reservations.sell),
		pendingWithdrawals:reservations.withdrawals,
		nonWithdrawableEarnings,
	});
}
