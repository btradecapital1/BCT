import 'server-only';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {AUREVIA_AI_SYSTEM_PROMPT} from '@/lib/openai-client';

const nuanceApiBaseUrl='https://api.nuancelabs.ai';
const sessionLifetimeSeconds=900;
const accountOverviewTool={
	type:'function',
	name:'get_my_account_overview',
	description:'Reads the signed-in user’s own BtradeCapital account mode, verification state, wallet ledger balance, and recent funding request statuses. Never use this for another person.',
	parameters:{type:'object',properties:{},additionalProperties:false},
};

const tokenResponseSchema=z.object({
	token:z.string().regex(/^st_[A-Za-z0-9._:-]{1,2048}$/),
	expires_at:z.string().datetime({offset:true}),
	warnings:z.array(z.string()).optional(),
}).passthrough();

export class NuanceApiError extends Error{
	readonly status:number;

	constructor(status:number){
		super('NUANCE_UPSTREAM_ERROR');
		this.name='NuanceApiError';
		this.status=status;
	}
}

export function nuanceEndUserId(userId:string){
	return createHash('sha256').update(userId).digest('hex');
}

export async function createNuanceSessionToken(userId:string){
	const apiKey=process.env.NUANCE_API_KEY?.trim();
	if(!apiKey)throw new Error('NUANCE_NOT_CONFIGURED');

	const response=await fetch(`${nuanceApiBaseUrl}/session-tokens`,{
		method:'POST',
		headers:{
			Authorization:`Bearer ${apiKey}`,
			'Content-Type':'application/json',
		},
		body:JSON.stringify({
			personality:{
				persona_id:'mira',
				system_prompt:AUREVIA_AI_SYSTEM_PROMPT,
			},
			interface_setup:{
				delegation:{
					type:'responses',
					responses:{
						model:'default',
						instructions:'Call get_my_account_overview only when the user asks about their own account facts, and relay its values accurately. Never claim a financial action or administrator decision was performed.',
						tools:[accountOverviewTool],
					},
				},
				video:{input:{camera:false}},
				runtime_tools:{end_call:true},
			},
			end_user_id:nuanceEndUserId(userId),
		}),
		signal:AbortSignal.timeout(10_000),
	});

	if(!response.ok)throw new NuanceApiError(response.status);

	let body:unknown;
	try{
		body=await response.json();
	}catch{
		throw new Error('NUANCE_INVALID_RESPONSE');
	}
	const parsed=tokenResponseSchema.safeParse(body);
	if(!parsed.success)throw new Error('NUANCE_INVALID_RESPONSE');
	const warnings=parsed.data.warnings||[];
	if(warnings.some(warning=>warning.toLowerCase().includes(accountOverviewTool.name))){
		throw new Error('NUANCE_ACCOUNT_TOOL_UNAVAILABLE');
	}

	return {
		token:parsed.data.token,
		expiresAt:parsed.data.expires_at,
		warnings,
		maxSessionSeconds:sessionLifetimeSeconds,
	};
}

export async function getNuanceUsage(){
	const apiKey=process.env.NUANCE_API_KEY?.trim();
	if(!apiKey)throw new Error('NUANCE_NOT_CONFIGURED');

	const response=await fetch(`${nuanceApiBaseUrl}/usage`,{
		headers:{Authorization:`Bearer ${apiKey}`},
		signal:AbortSignal.timeout(10_000),
		cache:'no-store',
	});
	if(!response.ok)throw new NuanceApiError(response.status);

	let body:unknown;
	try{
		body=await response.json();
	}catch{
		throw new Error('NUANCE_INVALID_RESPONSE');
	}
	const parsed=z.object({
		billing:z.object({available:z.number(),per_hour:z.number()}).passthrough().nullable(),
		limits:z.object({
			concurrent_sessions:z.number().optional(),
			hourly_conversations:z.number().optional(),
		}).passthrough(),
		active_sessions:z.number(),
	}).passthrough().safeParse(body);
	if(!parsed.success)throw new Error('NUANCE_INVALID_RESPONSE');
	return {
		availableCredits:parsed.data.billing?.available??null,
		pricePerHour:parsed.data.billing?.per_hour??null,
		activeSessions:parsed.data.active_sessions,
		concurrentConversations:parsed.data.limits.concurrent_sessions??null,
		hourlyConversations:parsed.data.limits.hourly_conversations??null,
	};
}
