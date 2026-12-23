import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {extname,join,relative,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import nextEnv from '@next/env';

const {loadEnvConfig}=nextEnv;
const textAssetExtensions=new Set(['.css','.html','.js','.json','.map','.mjs','.svg','.txt','.webmanifest','.xml']);

const publicNames=new Set([
	'NEXT_PUBLIC_APP_URL',
	'NEXT_PUBLIC_SUPABASE_URL',
	'NEXT_PUBLIC_VAPID_PUBLIC_KEY',
]);

function isCredentialName(name){
	if(publicNames.has(name))return false;
	return /(?:SECRET|PASSWORD|PRIVATE_KEY|API_KEY|TOKEN|DATABASE_URL|DIRECT_URL|ENCRYPTION_KEY|WEBHOOK_SECRET|CRON_SECRET|CLIENT_SECRET|SIGNING_KEY|CREDENTIAL)/u.test(name);
}

function hasPublicCredentialMarker(name,value){
	if(!name.startsWith('NEXT_PUBLIC_'))return false;
	if(name==='NEXT_PUBLIC_SUPABASE_ANON_KEY'){
		if(value.startsWith('sb_publishable_'))return false;
		try{
			const claims=JSON.parse(Buffer.from(value.split('.')[1]||'','base64url').toString('utf8'));
			return claims.role!=='anon';
		}catch{
			return true;
		}
	}
	return /(?:sb_secret_|sk_(?:live|test)_|-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16})/u.test(value);
}

function walk(directory){
	if(!existsSync(directory))return [];
	const files=[];
	for(const entry of readdirSync(directory,{withFileTypes:true})){
		const file=join(directory,entry.name);
		if(entry.isDirectory())files.push(...walk(file));
		else if(entry.isFile())files.push(file);
	}
	return files;
}

export function scanBrowserBundleSecrets({projectRoot=process.cwd(),distDir='.next',envValues=process.env}={}){
	const files=[...new Set([
		...walk(resolve(projectRoot,distDir,'static')),
		...walk(resolve(projectRoot,'public')),
	])].filter(file=>textAssetExtensions.has(extname(file).toLowerCase()));
	const credentials=Object.entries(envValues).filter(([name,value])=>
		typeof value==='string'&&value.length>=8&&(isCredentialName(name)||hasPublicCredentialMarker(name,value)));
	const violations=[];
	for(const file of files){
		const contents=readFileSync(file);
		for(const [name,value]of credentials){
			if(contents.includes(Buffer.from(value,'utf8')))violations.push({name,file:relative(projectRoot,file).split(sep).join('/')});
		}
	}
	return {
		filesScanned:files.length,
		violations:[...new Map(violations.map(item=>[`${item.name}:${item.file}`,item])).values()],
	};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
	const projectRoot=process.cwd();
	loadEnvConfig(projectRoot,true);
	const result=scanBrowserBundleSecrets({
		projectRoot,
		distDir:process.env.AUREVIA_NEXT_DIST_DIR?.trim()||'.next',
	});
	if(result.violations.length){
		console.error(`Browser bundle credential scan failed: ${result.violations.length} exposure(s).`);
		for(const item of result.violations)console.error(`- ${item.name}: ${item.file}`);
		process.exitCode=1;
	}else{
		console.log(`Browser bundle credential scan passed: ${result.filesScanned} files scanned.`);
	}
}
