import {describe, expect, it} from 'vitest';
import {getOrCreateDeviceId,isChartTimeframe,isRestorableWorkspacePath,readWorkspaceState,workspaceStorageKey,writeWorkspaceState} from '@/lib/workspace-persistence';

function createStorage(){
	const values=new Map<string,string>();
	return {
		getItem:(key:string)=>values.get(key)??null,
		setItem:(key:string,value:string)=>values.set(key,value),
		values,
	};
}

describe('device-scoped workspace persistence',()=>{
	it('creates one random device identifier and reuses it without fingerprinting',()=>{
		const storage=createStorage();
		const deviceId=getOrCreateDeviceId(storage);

		expect(deviceId).toMatch(/^[0-9a-f-]{36}$/i);
		expect(getOrCreateDeviceId(storage)).toBe(deviceId);
		expect(storage.values.size).toBe(1);
	});

	it('keeps state separated by user and device while restoring only safe preferences',()=>{
		const storage=createStorage();
		const firstDevice='c24b73c4-5c0d-4ed1-84e6-cb056a72ce1a';
		const otherDevice='f27e2512-6af9-45b3-9821-7acb01ef878d';
		const key=workspaceStorageKey(firstDevice,'user-1');
		writeWorkspaceState(storage,key,{lastPath:'/trade',timeframe:'15m',selectedMarket:'cmabc123456789xyz'});

		expect(readWorkspaceState(storage,key)).toMatchObject({lastPath:'/trade',timeframe:'15m',selectedMarket:'cmabc123456789xyz'});
		expect(readWorkspaceState(storage,workspaceStorageKey(otherDevice,'user-1'))).toBeNull();
		expect(readWorkspaceState(storage,workspaceStorageKey(firstDevice,'user-2'))).toBeNull();
	});

	it('rejects unsafe routes, unsupported intervals, and malformed stored state',()=>{
		const storage=createStorage();
		const key=workspaceStorageKey('c24b73c4-5c0d-4ed1-84e6-cb056a72ce1a','user-1');
		storage.setItem(key,JSON.stringify({version:1,updatedAt:Date.now(),lastPath:'/api/wallet',timeframe:'3m',selectedMarket:'BTCUSD'}));

		const restored=readWorkspaceState(storage,key);
		expect(restored?.selectedMarket).toBe('BTCUSD');
		expect(restored).not.toHaveProperty('lastPath');
		expect(restored).not.toHaveProperty('timeframe');
		expect(isRestorableWorkspacePath('/login')).toBe(false);
		expect(isChartTimeframe('3m')).toBe(false);
		storage.setItem(key,'{');
		expect(readWorkspaceState(storage,key)).toBeNull();
	});

	it('migrates valid version-one preferences and validates chart state',()=>{
		const storage=createStorage();
		const device='c24b73c4-5c0d-4ed1-84e6-cb056a72ce1a';
		const key=workspaceStorageKey(device,'user-1');
		const versionOneKey=key.replace(':v2:',':v1:');
		storage.setItem(versionOneKey,JSON.stringify({version:1,updatedAt:Date.now(),lastPath:'/trade',timeframe:'15m',selectedMarket:'cmabc123456789xyz'}));
		const migrated=readWorkspaceState(storage,key);
		expect(migrated).toMatchObject({version:2,lastPath:'/trade',timeframe:'15m',selectedMarket:'cmabc123456789xyz'});
		expect(JSON.parse(storage.values.get(key)||'{}')).toMatchObject({version:2});

		writeWorkspaceState(storage,key,{
			chartView:{timeframe:'15m',from:1_700_000_000,to:1_700_001_000},
			chartDisplay:{movingAverages:true,rsi:false,macd:true,volume:true,autoFollow:false},
			tradingLayout:'chart-focus',
			watchlistPreferences:{activeListId:'main',selectedSymbol:'BTC',sortMode:'custom'},
			dashboardArrangement:['market','watchlist','market','unknown'],
			sidebarCollapsed:true,
		});
		expect(readWorkspaceState(storage,key)).toMatchObject({
			chartView:{timeframe:'15m',from:1_700_000_000,to:1_700_001_000},
			chartDisplay:{movingAverages:true,rsi:false,macd:true,volume:true,autoFollow:false},
			tradingLayout:'chart-focus',
			watchlistPreferences:{activeListId:'main',selectedSymbol:'BTC',sortMode:'custom'},
			dashboardArrangement:['market','watchlist'],
			sidebarCollapsed:true,
		});
	});

	it('drops malformed chart preferences and does not migrate expired workspace data',()=>{
		const storage=createStorage();
		const key=workspaceStorageKey('c24b73c4-5c0d-4ed1-84e6-cb056a72ce1a','user-1');
		writeWorkspaceState(storage,key,{
			chartView:{timeframe:'15m',from:30,to:10},
			chartDisplay:{movingAverages:true,rsi:false,macd:true,volume:true,autoFollow:false},
			dashboardArrangement:['unknown'],
		});
		expect(readWorkspaceState(storage,key)).not.toHaveProperty('chartView');
		expect(readWorkspaceState(storage,key)).toMatchObject({dashboardArrangement:[]});
		const expiredKey=workspaceStorageKey('c24b73c4-5c0d-4ed1-84e6-cb056a72ce1a','expired-user');
		storage.setItem(expiredKey.replace(':v2:',':v1:'),JSON.stringify({version:1,updatedAt:Date.now()-181*24*60*60_000,lastPath:'/trade'}));
		expect(readWorkspaceState(storage,expiredKey)).toBeNull();
	});
});
