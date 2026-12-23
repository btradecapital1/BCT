import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	findUser:vi.fn(),
	findSnapshot:vi.fn(),
	createSnapshot:vi.fn(),
	updateMany:vi.fn(),
	rateLimit:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({
	requireUser:mocks.requireUser,
	authFailureStatus:(error:unknown)=>{
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return 401;
		if(error instanceof Error&&error.message==='FORBIDDEN')return 403;
		return null;
	},
}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.findUser},
	marketWatchlistSnapshot:{
		findUnique:mocks.findSnapshot,
		findUniqueOrThrow:mocks.findSnapshot,
		create:mocks.createSnapshot,
		updateMany:mocks.updateMany,
	},
}}));
vi.mock('@/lib/distributed-rate-limit',()=>({distributedRateLimit:mocks.rateLimit}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:()=>true}));

import {GET,PUT} from '@/app/api/market/watchlists/route';

const snapshots=new Map<string,{state:unknown;revision:number}>();
let authenticatedUserId='user-1';
const state={
	watchlists:[
		{id:'market-default',name:'My Watchlist',symbols:['btc','BTC','eth']},
		{id:'other-list',name:'Other',symbols:['AAPL']},
	],
	activeWatchlistId:'missing-list',
	selectedSymbol:'btc',
};
const request=(revision:number)=>new Request('https://aurevia.example/api/market/watchlists',{
	method:'PUT',
	headers:{'content-type':'application/json'},
	body:JSON.stringify({revision,state}),
});

beforeEach(()=>{
	snapshots.clear();
	authenticatedUserId='user-1';
	mocks.requireUser.mockReset().mockImplementation(async()=>({id:authenticatedUserId}));
	mocks.findUser.mockReset().mockResolvedValue({status:'ACTIVE'});
	mocks.findSnapshot.mockReset().mockResolvedValue(null);
	mocks.createSnapshot.mockReset().mockImplementation(({data})=>{
		const snapshot={state:data.state,revision:data.revision};
		snapshots.set(data.userId,snapshot);
		return Promise.resolve(snapshot);
	});
	mocks.findSnapshot.mockImplementation(({where})=>Promise.resolve(snapshots.get(where.userId)||null));
	mocks.updateMany.mockReset().mockImplementation(({where,data})=>{
		const current=snapshots.get(where.userId);
		if(!current||current.revision!==where.revision)return Promise.resolve({count:0});
		const snapshot={state:data.state,revision:current.revision+1};
		snapshots.set(where.userId,snapshot);
		return Promise.resolve({count:1});
	});
	mocks.rateLimit.mockReset().mockResolvedValue(undefined);
});
afterEach(()=>vi.restoreAllMocks());

describe('market watchlist snapshot API',()=>{
	it('returns private per-user state and revision for cross-device restoration',async()=>{
		mocks.findSnapshot.mockResolvedValue({state:{...state,selectedSymbol:'ETH'},revision:4});
		const response=await GET();
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(await response.json()).toMatchObject({revision:4,state:{selectedSymbol:'ETH'}});
		expect(mocks.findSnapshot).toHaveBeenCalledWith({where:{userId:'user-1'},select:{state:true,revision:true}});
	});

	it('creates only the authenticated user snapshot and deduplicates symbol values',async()=>{
		const response=await PUT(request(0));
		expect(response.status).toBe(200);
		expect(mocks.createSnapshot).toHaveBeenCalledWith(expect.objectContaining({
			data:expect.objectContaining({
				userId:'user-1',
				revision:1,
				state:expect.objectContaining({
					activeWatchlistId:'market-default',
					selectedSymbol:'BTC',
					watchlists:expect.arrayContaining([
						expect.objectContaining({id:'market-default',symbols:['BTC','ETH']}),
					]),
				}),
			}),
		}));
	});

	it('uses optimistic revisions to reject writes that could overwrite another device',async()=>{
		const response=await PUT(request(3));
		expect(response.status).toBe(409);
		expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
			where:{userId:'user-1',revision:3},
		}));
	});

	it('rejects invalid snapshots and never serves a disabled user',async()=>{
		const invalid=await PUT(new Request('https://aurevia.example/api/market/watchlists',{
			method:'PUT',headers:{'content-type':'application/json'},
			body:JSON.stringify({revision:0,state:{...state,watchlists:[]}}),
		}));
		expect(invalid.status).toBe(400);

		mocks.findUser.mockResolvedValue({status:'SUSPENDED'});
		const disabled=await GET();
		expect(disabled.status).toBe(403);
	});

	it('restores a user snapshot across devices without exposing it to another account',async()=>{
		const saved=await PUT(request(0));
		expect(saved.status).toBe(200);
		const restored=await GET();
		expect(await restored.json()).toMatchObject({state:{selectedSymbol:'BTC'},revision:1});

		authenticatedUserId='user-2';
		const isolated=await GET();
		expect(await isolated.json()).toEqual({state:null,revision:0});
	});
});
