import {describe,expect,it} from 'vitest';
import {validateDepositScreenshotSelection} from '@/components/DepositEvidenceUploader';

describe('deposit screenshot selection validation',()=>{
	it('accepts matching PNG, JPEG, and WebP files within the upload limit',()=>{
		expect(validateDepositScreenshotSelection({name:'payment.png',type:'image/png',size:1024})).toBeNull();
		expect(validateDepositScreenshotSelection({name:'payment.jpeg',type:'image/jpeg',size:1024})).toBeNull();
		expect(validateDepositScreenshotSelection({name:'payment.webp',type:'image/webp',size:1024})).toBeNull();
	});

	it('rejects empty, oversized, unsupported, or mismatched files',()=>{
		expect(validateDepositScreenshotSelection({name:'payment.png',type:'image/png',size:0})).toContain('non-empty');
		expect(validateDepositScreenshotSelection({name:'payment.png',type:'image/png',size:5*1024*1024+1})).toContain('5 MB');
		expect(validateDepositScreenshotSelection({name:'payment.pdf',type:'application/pdf',size:1024})).toContain('PNG, JPEG, or WebP');
		expect(validateDepositScreenshotSelection({name:'payment.jpg',type:'image/png',size:1024})).toContain('matching');
	});
});
