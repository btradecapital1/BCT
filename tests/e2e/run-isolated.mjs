import nextEnv from '@next/env';
import {spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {open,readFile,unlink} from 'node:fs/promises';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {isolateExternalProviderEnvironment} from './isolate-provider-environment.mjs';

const {loadEnvConfig}=nextEnv;
const projectRoot=process.cwd();
const prismaCli=resolve(projectRoot,'node_modules/prisma/build/index.js');
const nextCli=resolve(projectRoot,'node_modules/next/dist/bin/next');
for(const name of ['DATABASE_URL','DIRECT_URL'])delete process.env[name];
loadEnvConfig(projectRoot,false,undefined,true);

const activeChildren=new Set();
let interruptedSignal=null;

function signalChild(child,signal){
	if(!child.pid||child.exitCode!==null||child.signalCode!==null)return;
	try{
		if(process.platform==='win32')child.kill(signal);
		else process.kill(-child.pid,signal);
	}catch(error){
		if(!error||typeof error!=='object'||!('code'in error)||error.code!=='ESRCH')throw error;
	}
}

function spawnChild(command,args,options={}){
	const child=spawn(command,args,{
		cwd:projectRoot,
		detached:process.platform!=='win32',
		...options,
	});
	activeChildren.add(child);
	child.once('close',()=>activeChildren.delete(child));
	child.once('error',()=>activeChildren.delete(child));
	return child;
}

function handleSignal(signal){
	if(interruptedSignal)return;
	interruptedSignal=signal;
	console.error(`Received ${signal}; stopping active isolated E2E child processes.`);
	for(const child of activeChildren){
		signalChild(child,'SIGTERM');
		const forceTimer=setTimeout(()=>signalChild(child,'SIGKILL'),5_000);
		forceTimer.unref();
	}
}

const handleSigint=()=>handleSignal('SIGINT');
const handleSigterm=()=>handleSignal('SIGTERM');
process.on('SIGINT',handleSigint);
process.on('SIGTERM',handleSigterm);

function throwIfInterrupted(){
	if(interruptedSignal)throw new Error(`Isolated E2E run interrupted by ${interruptedSignal}.`);
}

function run(command,args,options={},timeoutMs=0){
	throwIfInterrupted();
	return new Promise((resolve,reject)=>{
		const child=spawnChild(command,args,{stdio:'inherit',...options});
		let timedOut=false;
		let forceTimer;
		const timeout=timeoutMs?setTimeout(()=>{
			timedOut=true;
			signalChild(child,'SIGTERM');
			forceTimer=setTimeout(()=>signalChild(child,'SIGKILL'),5_000);
			forceTimer.unref();
		},timeoutMs):undefined;
		child.once('error',error=>{
			if(timeout)clearTimeout(timeout);
			if(forceTimer)clearTimeout(forceTimer);
			reject(error);
		});
		child.once('close',(code,signal)=>{
			if(timeout)clearTimeout(timeout);
			if(forceTimer)clearTimeout(forceTimer);
			resolve({code,signal,timedOut});
		});
	});
}

function capture(command,args,{input,timeoutMs=15_000,allowAfterInterrupt=false}={}){
	if(interruptedSignal&&!allowAfterInterrupt)throw new Error(`Isolated E2E run interrupted by ${interruptedSignal}.`);
	return new Promise((resolve,reject)=>{
		const child=spawnChild(command,args,{stdio:['pipe','pipe','pipe']});
		let stdout='';
		let stderr='';
		let timedOut=false;
		let forceTimer;
		const timeout=setTimeout(()=>{
			timedOut=true;
			signalChild(child,'SIGTERM');
			forceTimer=setTimeout(()=>signalChild(child,'SIGKILL'),5_000);
			forceTimer.unref();
		},timeoutMs);
		child.stdout.setEncoding('utf8').on('data',chunk=>stdout+=chunk);
		child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
		if(input)child.stdin.end(input);else child.stdin.end();
		child.once('error',error=>{
			clearTimeout(timeout);
			if(forceTimer)clearTimeout(forceTimer);
			reject(error);
		});
		child.once('close',(code,signal)=>{
			clearTimeout(timeout);
			if(forceTimer)clearTimeout(forceTimer);
			resolve({
				code:timedOut?124:code,
				signal,
				stdout:stdout.trim(),
				stderr:timedOut?`${stderr.trim()}\nCommand timed out after ${timeoutMs}ms.`.trim():stderr.trim(),
			});
		});
	});
}

async function reserveLoopbackPort(){
	const server=createServer();
	await new Promise((resolve,reject)=>{
		server.once('error',reject);
		server.listen(0,'127.0.0.1',resolve);
	});
	const address=server.address();
	if(!address||typeof address==='string')throw new Error('Unable to reserve an isolated E2E port.');
	return {port:address.port,server};
}

function releasePortReservation(server){
	return new Promise((resolve,reject)=>{
		if(!server.listening)return resolve();
		server.close(error=>error?reject(error):resolve());
	});
}

async function removeStaleBuildLock(lockPath){
	let ownership;
	try{ownership=await readFile(lockPath,'utf8')}
	catch(error){return Boolean(error&&typeof error==='object'&&'code'in error&&error.code==='ENOENT')}
	let owner;
	try{owner=JSON.parse(ownership)}catch{return false}
	if(!Number.isSafeInteger(owner?.pid)||owner.pid===process.pid)return false;
	try{process.kill(owner.pid,0);return false}
	catch(error){
		if(!error||typeof error!=='object'||!('code'in error)||error.code!=='ESRCH')return false;
	}
	const current=await readFile(lockPath,'utf8').catch(error=>{
		if(error&&typeof error==='object'&&'code'in error&&error.code==='ENOENT')return null;
		throw error;
	});
	if(current!==ownership)return false;
	await unlink(lockPath);
	console.warn(`Removed stale isolated E2E build lock left by process ${owner.pid}.`);
	return true;
}

async function acquireBuildLock(){
	const lockPath=resolve(projectRoot,'.next-e2e.lock');
	const ownership=JSON.stringify({pid:process.pid,token:randomUUID()});
	const startedAt=Date.now();
	let reportedWait=false;
	while(true){
		throwIfInterrupted();
		try{
			const lock=await open(lockPath,'wx',0o600);
			try{await lock.writeFile(ownership)}finally{await lock.close()}
			return async()=>{
				const current=await readFile(lockPath,'utf8');
				if(current!==ownership)throw new Error('Isolated E2E build lock ownership changed; refusing to remove it.');
				await unlink(lockPath);
			};
		}catch(error){
			if(error?.code!=='EEXIST')throw error;
			if(Date.now()-startedAt>=120*60_000)throw new Error('Timed out waiting for the isolated E2E build lock. Inspect .next-e2e.lock and remove it only if its owner is no longer running.',{cause:error});
			if(await removeStaleBuildLock(lockPath))continue;
			if(!reportedWait){
				console.log('Another isolated E2E run is using the shared Next.js build output; waiting for it to finish.');
				reportedWait=true;
			}
			await new Promise(resolve=>setTimeout(resolve,1000));
		}
	}
}

const containerName=`aurevia-e2e-${randomUUID()}`;
const e2eAdminEmail=`aurevia-e2e-admin-${randomUUID()}@example.invalid`;
const e2eAdminPassword=`Aa1!${randomUUID()}`;
const e2eTestSecret=randomBytes(32).toString('hex');
const databaseName='aurevia_e2e';
const databaseUser='aurevia_e2e';
const twelveDataMock=process.argv.includes('--twelve-data-mock');
const playwrightArguments=process.argv.slice(2).filter(argument=>argument!=='--twelve-data-mock');
const useDevelopmentE2eServer=process.env.AUREVIA_E2E_DEV_SERVER==='1';
const portReservations=[];
let containerStarted=false;
let exitCode=1;
let releaseBuildLock=null;

try{
	releaseBuildLock=await acquireBuildLock();
	throwIfInterrupted();
	const started=await capture('docker',['run','--detach','--rm','--name',containerName,'--publish','127.0.0.1::5432','--env',`POSTGRES_DB=${databaseName}`,'--env',`POSTGRES_USER=${databaseUser}`,'--env','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine']);
	if(started.code!==0)throw new Error(`Unable to start the isolated PostgreSQL container: ${started.stderr.slice(0,500)}`);
	containerStarted=true;
	const published=await capture('docker',['port',containerName,'5432/tcp']);
	const portMatch=/^127\.0\.0\.1:(\d+)$/.exec(published.stdout);
	if(published.code!==0||!portMatch)throw new Error('Unable to confirm the loopback-only PostgreSQL port.');
	const databaseUrl=`postgresql://${databaseUser}@127.0.0.1:${portMatch[1]}/${databaseName}?schema=public`;
	const appPortReservation=await reserveLoopbackPort();
	portReservations.push(appPortReservation.server);
	const providerPortReservation=await reserveLoopbackPort();
	portReservations.push(providerPortReservation.server);
	const appHost='127.0.0.1';
	const appUrl=`http://${appHost}:${appPortReservation.port}`;
	const providerUrl=`http://127.0.0.1:${providerPortReservation.port}`;
	const environment={
		...process.env,
		DATABASE_URL:databaseUrl,DIRECT_URL:databaseUrl,AUREVIA_E2E_DATABASE_URL:databaseUrl,AUREVIA_E2E_DIRECT_URL:databaseUrl,
		AUREVIA_E2E_APP_PORT:String(appPortReservation.port),AUREVIA_E2E_PROVIDER_PORT:String(providerPortReservation.port),
		AUREVIA_E2E_APP_URL:appUrl,AUREVIA_E2E_PROVIDER_URL:providerUrl,AUREVIA_E2E_APP_HOST:appHost,
		...(useDevelopmentE2eServer?{}:{AUREVIA_E2E_PREBUILT_SERVER:'1'}),
		AUREVIA_NEXT_DIST_DIR:'.next-e2e',
		NEXTAUTH_SECRET:e2eTestSecret,VERIFICATION_CODE_SECRET:e2eTestSecret,
		NEXTAUTH_URL:appUrl,NEXT_PUBLIC_APP_URL:appUrl,
		AUREVIA_E2E_ALLOW_HTTP_PROVIDER:'1',
		CRON_SECRET:randomUUID(),PORT:String(appPortReservation.port),NODE_ENV:useDevelopmentE2eServer?'development':'production',
		ADMIN_EMAIL:e2eAdminEmail,ADMIN_PASSWORD:e2eAdminPassword,
		AUREVIA_E2E_ADMIN_EMAIL:e2eAdminEmail,AUREVIA_E2E_ADMIN_PASSWORD:e2eAdminPassword,
		TWELVE_DATA_API_KEY:'',TWELVE_DATA_BASE_URL:'https://api.twelvedata.com',
		MARKET_DATA_DISPLAY_LICENSES_CONFIRMED:'false',
		AUREVIA_E2E_TWELVE_DATA_MOCK:twelveDataMock?'1':'',
		AKEDLY_ENABLED:'false',AKEDLY_API_KEY:'',AKEDLY_PIPELINE_ID:'',AKEDLY_WIDGET_ID:'',
		AKEDLY_PUBLIC_KEY:'',AKEDLY_WIDGET_SECRET:'',AKEDLY_WEBHOOK_SECRET:'',
		AUREVIA_KYC_ENGINE:'internal',AUREVIA_KYC_ENABLED:'true',KYC_MAX_DOCUMENT_SIZE_MB:'15',
		KYC_ENCRYPTION_KEY:Buffer.alloc(32,3).toString('base64'),
		WITHDRAWAL_DESTINATION_ENCRYPTION_KEY:Buffer.alloc(32,1).toString('base64'),
		TOTP_ENCRYPTION_KEY:Buffer.alloc(32,2).toString('base64'),
	};
	isolateExternalProviderEnvironment(environment);
	Object.assign(environment,{
		TWELVE_DATA_API_KEY:twelveDataMock?'aurevia-e2e-only-not-a-real-key':'',
		TWELVE_DATA_BASE_URL:'https://api.twelvedata.com',
		MARKET_DATA_DISPLAY_LICENSES_CONFIRMED:twelveDataMock?'true':'false',
		AUREVIA_E2E_DISABLE_EXTERNAL_MARKET_DATA:twelveDataMock?'':'1',
		AKEDLY_ENABLED:'false',
	});
	for(const name of Object.keys(environment))if(/SUPABASE|STORAGE/i.test(name))environment[name]='';
	Object.assign(environment,{SUPABASE_URL:'',SUPABASE_SERVICE_ROLE_KEY:'',NEXT_PUBLIC_SUPABASE_URL:'',NEXT_PUBLIC_SUPABASE_ANON_KEY:''});
	let ready=false;
	for(let attempt=0;attempt<60;attempt++){
		throwIfInterrupted();
		const logs=await capture('docker',['logs',containerName]);
		if(logs.code!==0)throw new Error(`The isolated PostgreSQL container stopped before readiness: ${logs.stderr.slice(0,500)}`);
		const initComplete=`${logs.stdout}\n${logs.stderr}`.includes('PostgreSQL init process complete; ready for start up.');
		if(initComplete){
			const check=await capture('docker',['exec',containerName,'psql','-v','ON_ERROR_STOP=1','-U',databaseUser,'-d',databaseName,'-c','SELECT 1']);
			if(check.code===0){ready=true;break;}
		}
		await new Promise(resolve=>setTimeout(resolve,1000));
	}
	if(!ready)throw new Error('The isolated PostgreSQL container did not become ready.');
	const storageBootstrap=`CREATE ROLE postgres SUPERUSER LOGIN;\nDO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;\nDO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;\nCREATE SCHEMA storage;\nCREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false, file_size_limit bigint, owner uuid, owner_id text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), avif_autodetection boolean NOT NULL DEFAULT false);\nCREATE TABLE storage.objects (id bigserial PRIMARY KEY, bucket_id text NOT NULL REFERENCES storage.buckets(id), name text NOT NULL, UNIQUE(bucket_id,name));\n		INSERT INTO storage.buckets (id,name,public,file_size_limit) VALUES ('kyc-documents','kyc-documents',false,10485760),('kyc-evidence','kyc-evidence',false,15728640),('profile-avatars','profile-avatars',false,5242880),('wallet-receipts','wallet-receipts',false,10485760),('support-attachments','support-attachments',false,10485760),('client-stories','client-stories',false,5242880),('stories','stories',false,52428800),('tax-documents','tax-documents',false,12582912);\n`;
	const bootstrapped=await capture('docker',['exec','-i',containerName,'psql','-v','ON_ERROR_STOP=1','-U',databaseUser,'-d',databaseName],{input:storageBootstrap});
	if(bootstrapped.code!==0)throw new Error(`Unable to initialize isolated Storage policy prerequisites: ${bootstrapped.stderr.slice(0,500)}`);
	const migrated=await run(process.execPath,[prismaCli,'migrate','deploy'],{env:environment},300_000);
	if(migrated.code!==0||migrated.signal||migrated.timedOut){
		throw new Error(`Prisma migrations failed on the isolated E2E database (${migrated.timedOut?'timed out':migrated.signal?`received ${migrated.signal}`:`exit code ${migrated.code??'unknown'}`}).`);
	}
	throwIfInterrupted();
	const buildEnvironment={...environment,NODE_OPTIONS:'--max-old-space-size=2048'};
	const generated=await run(process.execPath,[prismaCli,'generate'],{env:buildEnvironment},300_000);
	if(generated.code!==0||generated.signal||generated.timedOut){
		throw new Error(`Prisma Client generation failed for the isolated E2E run (${generated.timedOut?'timed out':generated.signal?`received ${generated.signal}`:`exit code ${generated.code??'unknown'}`}).`);
	}
	throwIfInterrupted();
	if(!useDevelopmentE2eServer){
		console.log('Building the isolated production E2E app.');
		const built=await run(process.execPath,[nextCli,'build','--webpack'],{env:buildEnvironment},600_000);
		if(built.code!==0||built.signal||built.timedOut){
			throw new Error(`Isolated E2E production build failed (${built.timedOut?'timed out':built.signal?`received ${built.signal}`:`exit code ${built.code??'unknown'}`}).`);
		}
	}
	throwIfInterrupted();
	console.log('Running Playwright against a disposable loopback-only PostgreSQL database.');
	await Promise.all(portReservations.map(releasePortReservation));
	const result=await run('npm',['run','test:e2e','--',...playwrightArguments],{env:environment});
	exitCode=result.signal?result.signal==='SIGINT'?130:result.signal==='SIGTERM'?143:1:result.code??1;
}catch(error){
	console.error(error instanceof Error?error.message:'Isolated E2E setup failed.');
}finally{
	try{await Promise.all(portReservations.map(releasePortReservation))}
	catch(error){
		console.error(`Unable to release isolated E2E ports: ${error instanceof Error?error.message:'unknown error'}`);
		exitCode=1;
	}
	if(containerStarted){
		try{
			const removed=await capture('docker',['rm','--force',containerName],{allowAfterInterrupt:true});
			if(removed.code!==0||removed.signal||removed.timedOut){
				console.error(`Unable to remove the isolated E2E PostgreSQL container (${removed.signal?`received ${removed.signal}`:removed.timedOut?'timed out':`exit code ${removed.code??'unknown'}`}): ${removed.stderr.slice(0,500)}`);
				exitCode=1;
			}
		}catch(error){
			console.error(`Unable to remove the isolated E2E PostgreSQL container: ${error instanceof Error?error.message:'unknown error'}`);
			exitCode=1;
		}
	}
	if(releaseBuildLock){
		try{await releaseBuildLock()}
		catch(error){
			console.error(`Unable to release isolated E2E build lock: ${error instanceof Error?error.message:'unknown error'}`);
			exitCode=1;
		}
	}
}
process.off('SIGINT',handleSigint);
process.off('SIGTERM',handleSigterm);
process.exitCode=interruptedSignal==='SIGINT'?130:interruptedSignal==='SIGTERM'?143:exitCode??1;
