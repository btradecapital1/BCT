import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({findUnique:vi.fn()}));

vi.mock('@/lib/db',()=>({db:{systemSetting:{findUnique:mocks.findUnique}}}));

import {getAiEngineStatus} from '@/lib/ai-gateway';
import {decryptAiCredential,encryptAiCredential,getApprovedAiCredential} from '@/lib/ai-credential-vault';

const encryptionKey=Buffer.alloc(32,7).toString('base64');

afterEach(()=>vi.unstubAllEnvs());
beforeEach(()=>{
	vi.stubEnv('AI_SECRETS_ENCRYPTION_KEY',encryptionKey);
	vi.stubEnv('OPENROUTER_API_KEY','');
	vi.stubEnv('GEMINI_API_KEY','');
	vi.stubEnv('GROQ_API_KEY','');
	vi.stubEnv('AI_PROVIDER','openrouter');
	vi.stubEnv('AI_MODEL','');
	vi.stubEnv('OPENROUTER_FREE_MODEL','');
	vi.stubEnv('AI_BACKUP_PROVIDERS','');
	mocks.findUnique.mockReset().mockResolvedValue(null);
});

describe('encrypted AI provider credentials',()=>{
	it('encrypts and decrypts credentials with authenticated encryption',()=>{
		const encrypted=encryptAiCredential('test-provider-secret');

		expect(decryptAiCredential(encrypted)).toBe('test-provider-secret');
		expect(JSON.stringify(encrypted)).not.toContain('test-provider-secret');
	});

	it('returns an empty credential only when no stored value exists',async()=>{
		await expect(getApprovedAiCredential('openrouter')).resolves.toBe('');
	});

	it('surfaces invalid stored records instead of treating them as missing credentials',async()=>{
		mocks.findUnique.mockResolvedValueOnce({value:'not-json'});

		await expect(getApprovedAiCredential('openrouter')).rejects.toThrow('AI_CREDENTIAL_RECORD_INVALID');
	});

	it('surfaces authentication failures for tampered encrypted records',async()=>{
		const encrypted=encryptAiCredential('test-provider-secret');
		encrypted.ciphertext=Buffer.alloc(32,4).toString('base64');
		mocks.findUnique.mockResolvedValueOnce({value:JSON.stringify(encrypted)});

		await expect(getApprovedAiCredential('openrouter')).rejects.toThrow('AI_CREDENTIAL_DECRYPTION_FAILED');
	});

	it('reports a missing encryption key as a configuration failure without exposing credentials',async()=>{
		const encrypted=encryptAiCredential('test-provider-secret');
		mocks.findUnique.mockImplementation(async({where}:{where:{key:string}})=>
			where.key==='aurevia.ai.credential.openrouter'?{value:JSON.stringify(encrypted)}:null);
		vi.stubEnv('AI_SECRETS_ENCRYPTION_KEY','');

		const status=await getAiEngineStatus();
		const provider=status.providers.find(item=>item.provider==='openrouter');

		expect(provider).toMatchObject({
			status:'CONFIGURATION_REQUIRED',
			detail:expect.stringContaining('AI_SECRETS_ENCRYPTION_KEY is missing or invalid'),
		});
		expect(JSON.stringify(status)).not.toContain('test-provider-secret');
	});
});
