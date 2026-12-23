import {AccountMode,Prisma} from '@prisma/client';
import {ensureSystemAccount,ensureUserLedger,postDoubleEntry} from '@/lib/ledger';
import {getTreasuryAvailable} from '@/lib/platform-bank';

export async function postSimulatedInvestmentPayout(tx:Prisma.TransactionClient,input:{
	investmentId:string;
	userId:string;
	accountMode:AccountMode;
	principal:Prisma.Decimal;
	payout:Prisma.Decimal;
	opportunityTitle:string;
}){
	if(input.payout.lte(0))return;
	const escrow=await ensureSystemAccount(tx,`SYSTEM:INVESTMENT_ESCROW:${input.accountMode}:USD`,`${input.accountMode} simulated investment escrow`,'USD',input.accountMode);
	const userAccount=await ensureUserLedger(tx,input.userId,input.accountMode,'USD');
	const principalReturn=Prisma.Decimal.min(input.principal,input.payout);
	await postDoubleEntry(tx,{reference:`INVESTMENT:${input.investmentId}:PAYOUT`,description:`Return simulated investment principal for ${input.opportunityTitle}`,debitAccountId:escrow.id,creditAccountId:userAccount.id,amount:principalReturn});
	const earnings=input.payout.minus(principalReturn);
	if(earnings.gt(0)){
		if(input.accountMode===AccountMode.REAL){
			const treasury=await ensureSystemAccount(tx,`SYSTEM:REAL:TREASURY:USD`,'Real internal treasury USD','USD',AccountMode.REAL);
			await tx.$queryRaw`SELECT "id" FROM "LedgerAccount" WHERE "id" = ${treasury.id} FOR UPDATE`;
			const available=await getTreasuryAvailable(tx,'USD');
			if(available.lt(earnings))throw new Error('INSUFFICIENT_TREASURY_BALANCE');
			const simulatedEarnings=await ensureSystemAccount(tx,'SYSTEM:REAL:SIMULATED_INVESTMENT_EARNINGS:USD','Real non-withdrawable simulated investment earnings USD','USD',AccountMode.REAL);
			await postDoubleEntry(tx,{reference:`INVESTMENT:${input.investmentId}:EARNINGS`,description:`Non-withdrawable simulated Real investment earnings for ${input.opportunityTitle}`,debitAccountId:treasury.id,creditAccountId:simulatedEarnings.id,amount:earnings});
		}else{
			const earningsAccount=await ensureSystemAccount(tx,`SYSTEM:SIMULATED_INVESTMENT_EARNINGS:${input.accountMode}:USD`,`${input.accountMode} simulated investment earnings expense`,'USD',input.accountMode);
			await postDoubleEntry(tx,{reference:`INVESTMENT:${input.investmentId}:EARNINGS`,description:`Credit simulated investment earnings for ${input.opportunityTitle}`,debitAccountId:earningsAccount.id,creditAccountId:userAccount.id,amount:earnings});
		}
	}
}
