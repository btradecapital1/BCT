import {afterEach,describe,expect,it} from 'vitest';
import {decryptWithdrawalBeneficiary,encryptWithdrawalBeneficiary,maskWithdrawalAccountNumber} from '@/lib/withdrawal-beneficiary';

const originalKey=process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY;

afterEach(()=>{
	if(originalKey===undefined)delete process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY;
	else process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY=originalKey;
});

describe('encrypted withdrawal beneficiary details',()=>{
	it('encrypts bank details at rest and decrypts them only with the configured key',()=>{
		process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
		const details={fullName:'Aurevia Customer',bankName:'Example Bank',accountNumber:'1234567890',countryCode:'US',currency:'USD',accountType:'PERSONAL' as const,preferred:false};
		const encrypted=encryptWithdrawalBeneficiary(details);

		expect(encrypted.ciphertext).not.toContain(details.accountNumber);
		expect(decryptWithdrawalBeneficiary(encrypted)).toEqual(details);
		expect(maskWithdrawalAccountNumber(details.accountNumber)).toBe('••••7890');
	});

	it('fails closed without a valid 32-byte encryption key',()=>{
		delete process.env.WITHDRAWAL_DESTINATION_ENCRYPTION_KEY;
		expect(()=>encryptWithdrawalBeneficiary({fullName:'Aurevia Customer',bankName:'Example Bank',accountNumber:'1234567890',countryCode:'US',currency:'USD',accountType:'PERSONAL',preferred:false}))
			.toThrow('WITHDRAWAL_DESTINATION_ENCRYPTION_KEY_REQUIRED');
	});
});
