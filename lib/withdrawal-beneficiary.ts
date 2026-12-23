import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';

export type WithdrawalBeneficiaryDetails={
	fullName:string;
	bankName:string;
	accountNumber:string;
	countryCode:string;
	currency:string;
	accountType:'PERSONAL'|'BUSINESS'|'SAVINGS'|'CURRENT'|'INTERNATIONAL'|'OTHER';
	bankCode?:string;
	routingCode?:string;
	swiftBic?:string;
	iban?:string;
	branchName?:string;
	beneficiaryAddress?:string;
	description?:string;
	preferred?:boolean;
};

export type CryptoDepositBeneficiaryDetails={
	label:string;
	cryptocurrency:string;
	network:string;
	walletAddress:string;
	memo?:string;
	preferred?:boolean;
};

function encryptionKey(){
	const encoded=process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY?.trim()||'';
	const key=Buffer.from(encoded,'base64');
	if(key.length!==32||key.toString('base64')!==encoded)throw new Error('WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED');
	return key;
}

export function encryptWithdrawalBeneficiary(details:WithdrawalBeneficiaryDetails){
	const iv=randomBytes(12);
	const cipher=createCipheriv('aes-256-gcm',encryptionKey(),iv);
	const ciphertext=Buffer.concat([cipher.update(JSON.stringify(details),'utf8'),cipher.final()]);
	return {ciphertext:ciphertext.toString('base64'),iv:iv.toString('base64'),authTag:cipher.getAuthTag().toString('base64')};
}

export function decryptWithdrawalBeneficiary(record:{ciphertext:string;iv:string;authTag:string}):WithdrawalBeneficiaryDetails{
	try{
		const decipher=createDecipheriv('aes-256-gcm',encryptionKey(),Buffer.from(record.iv,'base64'));
		decipher.setAuthTag(Buffer.from(record.authTag,'base64'));
		const plaintext=Buffer.concat([decipher.update(Buffer.from(record.ciphertext,'base64')),decipher.final()]).toString('utf8');
		const value:unknown=JSON.parse(plaintext);
		if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('WITHDRAWAL_BENEFICIARY_INVALID');
		const details=value as Partial<WithdrawalBeneficiaryDetails>;
		if(typeof details.fullName!=='string'||typeof details.bankName!=='string'||typeof details.accountNumber!=='string'
			||typeof details.countryCode!=='string'||typeof details.currency!=='string')throw new Error('WITHDRAWAL_BENEFICIARY_INVALID');
		const accountTypes=['PERSONAL','BUSINESS','SAVINGS','CURRENT','INTERNATIONAL','OTHER'] as const;
		return {
			fullName:details.fullName,bankName:details.bankName,accountNumber:details.accountNumber,
			countryCode:details.countryCode,currency:details.currency,
			accountType:accountTypes.includes(details.accountType as typeof accountTypes[number])?details.accountType as WithdrawalBeneficiaryDetails['accountType']:'PERSONAL',
			...(typeof details.bankCode==='string'?{bankCode:details.bankCode}:{}),
			...(typeof details.routingCode==='string'?{routingCode:details.routingCode}:{}),
			...(typeof details.swiftBic==='string'?{swiftBic:details.swiftBic}:{}),
			...(typeof details.iban==='string'?{iban:details.iban}:{}),
			...(typeof details.branchName==='string'?{branchName:details.branchName}:{}),
			...(typeof details.beneficiaryAddress==='string'?{beneficiaryAddress:details.beneficiaryAddress}:{}),
			...(typeof details.description==='string'?{description:details.description}:{}),
			preferred:details.preferred===true,
		};
	}catch(error){
		if(error instanceof Error&&error.message==='WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED')throw error;
		throw new Error('WITHDRAWAL_BENEFICIARY_DECRYPTION_FAILED');
	}
}

export function encryptCryptoDepositBeneficiary(details:CryptoDepositBeneficiaryDetails){
	const iv=randomBytes(12);
	const cipher=createCipheriv('aes-256-gcm',encryptionKey(),iv);
	const ciphertext=Buffer.concat([cipher.update(JSON.stringify(details),'utf8'),cipher.final()]);
	return {ciphertext:ciphertext.toString('base64'),iv:iv.toString('base64'),authTag:cipher.getAuthTag().toString('base64')};
}

export function decryptCryptoDepositBeneficiary(record:{ciphertext:string;iv:string;authTag:string}):CryptoDepositBeneficiaryDetails{
	try{
		const decipher=createDecipheriv('aes-256-gcm',encryptionKey(),Buffer.from(record.iv,'base64'));
		decipher.setAuthTag(Buffer.from(record.authTag,'base64'));
		const plaintext=Buffer.concat([decipher.update(Buffer.from(record.ciphertext,'base64')),decipher.final()]).toString('utf8');
		const value=JSON.parse(plaintext) as Partial<CryptoDepositBeneficiaryDetails>;
		if(typeof value.label!=='string'||typeof value.cryptocurrency!=='string'||typeof value.network!=='string'||typeof value.walletAddress!=='string'){
			throw new Error('CRYPTO_BENEFICIARY_INVALID');
		}
		return {
			label:value.label,
			cryptocurrency:value.cryptocurrency,
			network:value.network,
			walletAddress:value.walletAddress,
			...(typeof value.memo==='string'?{memo:value.memo}:{}),
			preferred:value.preferred===true,
		};
	}catch(error){
		if(error instanceof Error&&error.message==='WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED')throw error;
		throw new Error('CRYPTO_BENEFICIARY_DECRYPTION_FAILED');
	}
}

export function maskWithdrawalAccountNumber(accountNumber:string){
	return `••••${accountNumber.slice(-4)}`;
}

export function normalizeIban(value:string){
	return value.replace(/\s+/g,'').toUpperCase();
}

export function isValidIban(value:string){
	const iban=normalizeIban(value);
	if(!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban))return false;
	const rearranged=iban.slice(4)+iban.slice(0,4);
	let remainder=0;
	for(const character of rearranged){
		const digits=character>='A'&&character<='Z'?String(character.charCodeAt(0)-55):character;
		for(const digit of digits)remainder=(remainder*10+Number(digit))%97;
	}
	return remainder===1;
}
