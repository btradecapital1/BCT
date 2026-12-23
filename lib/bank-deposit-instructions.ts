import {z} from 'zod';

export const bankDepositInstructionsSchema=z.object({
	id:z.string().uuid(),
	enabled:z.boolean(),
	bankName:z.string().trim().min(2).max(120),
	accountName:z.string().trim().min(2).max(120),
	accountNumber:z.string().trim().min(4).max(64),
	paymentEmail:z.string().trim().email().max(254).optional().or(z.literal('')),
	currency:z.literal('USD'),
	instructions:z.string().trim().min(3).max(1000),
}).strict();

export type BankDepositInstructions=z.infer<typeof bankDepositInstructionsSchema>;

export const bankDepositInstructionsKey='AUREVIA_BANK_DEPOSIT_INSTRUCTIONS';

export async function readBankDepositInstructions(
	readSetting:(key:string)=>Promise<{value:string}|null>,
){
	const setting=await readSetting(bankDepositInstructionsKey);
	if(!setting)return null;
	let value:unknown;
	try{value=JSON.parse(setting.value)}
	catch{throw new Error('BANK_DEPOSIT_CONFIGURATION_INVALID')}
	const parsed=bankDepositInstructionsSchema.safeParse(value);
	if(!parsed.success)throw new Error('BANK_DEPOSIT_CONFIGURATION_INVALID');
	return parsed.data;
}
