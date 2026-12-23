const databaseName='aurevia-e2e-encryption-keys';
const databaseVersion=1;
const storeName='private-keys';

function openKeyDatabase(){
	if(typeof indexedDB==='undefined')throw new Error('Secure device key storage is unavailable in this browser.');
	return new Promise<IDBDatabase>((resolve,reject)=>{
		const request=indexedDB.open(databaseName,databaseVersion);
		request.onupgradeneeded=()=>{
			if(!request.result.objectStoreNames.contains(storeName)){
				request.result.createObjectStore(storeName,{keyPath:'id'});
			}
		};
		request.onsuccess=()=>resolve(request.result);
		request.onerror=()=>reject(request.error||new Error('Could not open secure device key storage.'));
		request.onblocked=()=>reject(new Error('Secure device key storage is blocked by another tab.'));
	});
}

function keyId(userId:string,version:number){
	if(!userId||userId.length>128||!Number.isSafeInteger(version)||version<1)throw new TypeError('Invalid encryption identity reference.');
	return `${userId}:${version}`;
}

function isPrivateRsaKey(value:unknown):value is CryptoKey{
	if(!value||typeof value!=='object')return false;
	const key=value as CryptoKey;
	return key.type==='private'&&key.algorithm.name==='RSA-OAEP'&&key.extractable===false&&key.usages.includes('decrypt');
}

export async function storeEncryptionPrivateKey(userId:string,version:number,key:CryptoKey){
	if(!isPrivateRsaKey(key))throw new TypeError('A non-extractable RSA private key is required.');
	const database=await openKeyDatabase();
	try{
		const transaction=database.transaction(storeName,'readwrite');
		const completed=new Promise<void>((resolve,reject)=>{
			transaction.oncomplete=()=>resolve();
			transaction.onabort=()=>reject(transaction.error||new Error('Device encryption key storage was aborted.'));
			transaction.onerror=()=>reject(transaction.error||new Error('Device encryption key storage failed.'));
		});
		const request=transaction.objectStore(storeName).put({id:keyId(userId,version),key});
		const stored=new Promise<void>((resolve,reject)=>{
			request.onsuccess=()=>resolve();
			request.onerror=()=>reject(request.error||new Error('Could not save the device encryption key.'));
		});
		await Promise.all([stored,completed]);
	}finally{database.close()}
}

export async function getEncryptionPrivateKey(userId:string,version:number){
	const database=await openKeyDatabase();
	try{
		const transaction=database.transaction(storeName,'readonly');
		const request=transaction.objectStore(storeName).get(keyId(userId,version)) as IDBRequest<{id:string;key:CryptoKey}|undefined>;
		const completed=new Promise<void>((resolve,reject)=>{
			transaction.oncomplete=()=>resolve();
			transaction.onabort=()=>reject(transaction.error||new Error('Device encryption key lookup was aborted.'));
			transaction.onerror=()=>reject(transaction.error||new Error('Device encryption key lookup failed.'));
		});
		const result=new Promise<{id:string;key:CryptoKey}|undefined>((resolve,reject)=>{
			request.onsuccess=()=>resolve(request.result);
			request.onerror=()=>reject(request.error||new Error('Could not load the device encryption key.'));
		});
		const [record]=await Promise.all([result,completed]);
		if(!record)return null;
		if(!isPrivateRsaKey(record.key))throw new Error('Stored device encryption key is invalid.');
		return record.key;
	}finally{database.close()}
}
