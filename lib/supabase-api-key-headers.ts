export type SupabaseApiKeyType='publishable'|'secret'|'legacy-anon-jwt'|'legacy-service-role-jwt'|'legacy-jwt'|'invalid';

export function classifySupabaseApiKey(value:string):SupabaseApiKeyType{
	const key=value.trim();
	if(/^sb_publishable_[A-Za-z0-9_-]+$/.test(key))return 'publishable';
	if(/^sb_secret_[A-Za-z0-9_-]+$/.test(key))return 'secret';
	const parts=key.split('.');
	if(parts.length!==3||!parts.every(Boolean))return 'invalid';
	try{
		const payload=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8')) as {role?:unknown};
		if(payload.role==='anon')return 'legacy-anon-jwt';
		if(payload.role==='service_role')return 'legacy-service-role-jwt';
		return 'legacy-jwt';
	}catch{return 'invalid'}
}

export function supabaseApiKeyHeaders(apiKey:string,initialHeaders?:HeadersInit){
	const headers=new Headers(initialHeaders);
	headers.set('apikey',apiKey);
	const type=classifySupabaseApiKey(apiKey);
	if(!headers.has('Authorization')&&(type==='legacy-anon-jwt'||type==='legacy-service-role-jwt')){
		headers.set('Authorization',`Bearer ${apiKey}`);
	}
	return headers;
}
