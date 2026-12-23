import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scanBrowserBundleSecrets} from '../scripts/scan-browser-bundle-secrets.mjs';

describe('browser bundle credential scan',()=>{
	let projectRoot:string;

	beforeEach(async()=>{
		projectRoot=await mkdtemp(join(tmpdir(),'aurevia-bundle-scan-'));
		await mkdir(join(projectRoot,'.next','static','chunks'),{recursive:true});
		await mkdir(join(projectRoot,'public'),{recursive:true});
	});

	afterEach(async()=>{
		await rm(projectRoot,{recursive:true,force:true});
	});

	it('reports exposed server credentials without returning their values',async()=>{
		const secret='server-only-password-value';
		await writeFile(join(projectRoot,'.next','static','chunks','main.js'),`window.config="${secret}"`);

		const result=scanBrowserBundleSecrets({projectRoot,envValues:{DATABASE_URL:secret}});

		expect(result.violations).toEqual([{name:'DATABASE_URL',file:'.next/static/chunks/main.js'}]);
		expect(JSON.stringify(result)).not.toContain(secret);
	});

	it('allows a public Supabase anon key but rejects a service-role key in the public variable',async()=>{
		const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url');
		const publicKey=`${encode({alg:'HS256'})}.${encode({role:'anon'})}.public-signature`;
		const serviceKey=`${encode({alg:'HS256'})}.${encode({role:'service_role'})}.private-signature`;

		expect(scanBrowserBundleSecrets({projectRoot,envValues:{NEXT_PUBLIC_SUPABASE_ANON_KEY:publicKey}}).violations).toEqual([]);
		expect(scanBrowserBundleSecrets({projectRoot,envValues:{NEXT_PUBLIC_SUPABASE_ANON_KEY:serviceKey}}).violations).toEqual([]);

		await writeFile(join(projectRoot,'.next','static','chunks','main.js'),serviceKey);
		expect(scanBrowserBundleSecrets({projectRoot,envValues:{NEXT_PUBLIC_SUPABASE_ANON_KEY:serviceKey}}).violations)
			.toEqual([{name:'NEXT_PUBLIC_SUPABASE_ANON_KEY',file:'.next/static/chunks/main.js'}]);
	});

	it('detects recognizable secret markers in public-prefixed variables',async()=>{
		const publicValue='sk_live_example_sensitive_marker';
		await writeFile(join(projectRoot,'public','config.js'),publicValue);

		const result=scanBrowserBundleSecrets({projectRoot,envValues:{NEXT_PUBLIC_WIDGET_CONFIG:publicValue}});

		expect(result.violations).toEqual([{name:'NEXT_PUBLIC_WIDGET_CONFIG',file:'public/config.js'}]);
	});
});
