'use client';

import {create} from 'zustand';
import {createJSONStorage,persist} from 'zustand/middleware';
import {DEFAULT_WATCHLIST,getMarketAsset} from '@/lib/live-market';

export type MarketWatchlist={id:string;name:string;symbols:string[]};
export type MarketWatchlistSnapshot={watchlists:MarketWatchlist[];activeWatchlistId:string;selectedSymbol:string};

type MarketWatchlistState=MarketWatchlistSnapshot&{
  watchlists:MarketWatchlist[];
  activeWatchlistId:string;
  selectedSymbol:string;
  setActiveWatchlist:(id:string)=>void;
  selectSymbol:(id:string)=>void;
  createWatchlist:(name:string)=>void;
  deleteActiveWatchlist:()=>void;
  addSymbol:(symbol:string)=>void;
  removeSymbol:(symbol:string)=>void;
  reorderSymbol:(from:string,to:string)=>void;
};

const initialWatchlist:MarketWatchlist={id:'market-default',name:'My Watchlist',symbols:DEFAULT_WATCHLIST};
let activeStorageScope='public';
let pendingLegacySnapshot:MarketWatchlistSnapshot|null=null;

function getScopedStorageKey(name:string){
  return activeStorageScope==='public'?name:`${name}:${encodeURIComponent(activeStorageScope)}`;
}

function isPersistedWatchlistState(value:unknown):value is Pick<MarketWatchlistState,'watchlists'|'activeWatchlistId'|'selectedSymbol'>{
  if(!value||typeof value!=='object')return false;
  const state=value as Record<string,unknown>;
  return Array.isArray(state.watchlists)
    &&state.watchlists.every(list=>!!list&&typeof list==='object'
      &&typeof list.id==='string'&&typeof list.name==='string'&&Array.isArray(list.symbols)
      &&list.symbols.every((symbol:unknown)=>typeof symbol==='string'))
    &&typeof state.activeWatchlistId==='string'&&typeof state.selectedSymbol==='string';
}

function storedSnapshot(scope:string):MarketWatchlistSnapshot|null{
  try{
    const key=scope==='public'?'aurevia-live-market-watchlists':`aurevia-live-market-watchlists:${encodeURIComponent(scope)}`;
    const stored=localStorage.getItem(key);
    if(!stored)return null;
    const parsed:unknown=JSON.parse(stored);
    if(!parsed||typeof parsed!=='object'||!('state' in parsed))return null;
    const state=Reflect.get(parsed,'state');
    if(!isPersistedWatchlistState(state))return null;
    return normalizeMarketWatchlistSnapshot(state);
  }catch{return null}
}

export function normalizeMarketWatchlistSnapshot(value:unknown):MarketWatchlistSnapshot|null{
  if(!isPersistedWatchlistState(value))return null;
  const seenIds=new Set<string>();
  const watchlists=value.watchlists.flatMap(list=>{
    const id=list.id.trim().slice(0,64);
    const name=list.name.trim().slice(0,36);
    if(!id||!name||seenIds.has(id))return [];
    seenIds.add(id);
    return [{id,name,symbols:[...new Set(list.symbols.map(symbol=>symbol.trim().toUpperCase()).filter(symbol=>!!getMarketAsset(symbol)))].slice(0,200)}];
  }).slice(0,25);
  if(!watchlists.length)return null;
  const selectedCandidate=value.selectedSymbol.trim().toUpperCase().slice(0,48);
  const selectedSymbol=getMarketAsset(selectedCandidate)?selectedCandidate:'BTC';
  const activeWatchlistId=watchlists.some(list=>list.id===value.activeWatchlistId)
    ?value.activeWatchlistId
    :watchlists[0].id;
  return {watchlists,activeWatchlistId,selectedSymbol};
}

export function mergeMarketWatchlistSnapshots(...snapshots:Array<MarketWatchlistSnapshot|null|undefined>):MarketWatchlistSnapshot{
  const lists=new Map<string,MarketWatchlist>();
  let activeWatchlistId='';
  let selectedSymbol='BTC';
  for(const candidate of snapshots){
    const snapshot=normalizeMarketWatchlistSnapshot(candidate);
    if(!snapshot)continue;
    for(const list of snapshot.watchlists){
      const current=lists.get(list.id);
      lists.set(list.id,current
        ?{...current,name:list.name,symbols:[...new Set([...current.symbols,...list.symbols])].slice(0,200)}
        :list);
    }
    if(snapshot.activeWatchlistId)activeWatchlistId=snapshot.activeWatchlistId;
    if(snapshot.selectedSymbol)selectedSymbol=snapshot.selectedSymbol;
  }
  const watchlists=[...lists.values()].slice(0,25);
  if(!watchlists.length)return {...defaultWatchlistState(useMarketWatchlists.getState())};
  if(!watchlists.some(list=>list.id===activeWatchlistId))activeWatchlistId=watchlists[0].id;
  return {watchlists,activeWatchlistId,selectedSymbol};
}

function defaultWatchlistState(state:MarketWatchlistState){
  return {...state,watchlists:[{...initialWatchlist,symbols:[...initialWatchlist.symbols]}],activeWatchlistId:initialWatchlist.id,selectedSymbol:'BTC'};
}

export const useMarketWatchlists=create<MarketWatchlistState>()(persist(set=>({
  watchlists:[initialWatchlist],
  activeWatchlistId:initialWatchlist.id,
  selectedSymbol:'BTC',
  setActiveWatchlist:id=>set({activeWatchlistId:id}),
  selectSymbol:selectedSymbol=>set({selectedSymbol}),
  createWatchlist:name=>set(state=>{
    const id=`list-${Date.now().toString(36)}`;
    return {watchlists:[...state.watchlists,{id,name:name.trim(),symbols:[]}],activeWatchlistId:id};
  }),
  deleteActiveWatchlist:()=>set(state=>{
    if(state.watchlists.length<2)return state;
    const watchlists=state.watchlists.filter(list=>list.id!==state.activeWatchlistId);
    return {watchlists,activeWatchlistId:watchlists[0].id};
  }),
  addSymbol:symbol=>set(state=>({watchlists:state.watchlists.map(list=>list.id===state.activeWatchlistId&&!list.symbols.includes(symbol)?{...list,symbols:[...list.symbols,symbol]}:list)})),
  removeSymbol:symbol=>set(state=>({watchlists:state.watchlists.map(list=>list.id===state.activeWatchlistId?{...list,symbols:list.symbols.filter(item=>item!==symbol)}:list)})),
  reorderSymbol:(from,to)=>set(state=>({watchlists:state.watchlists.map(list=>{
    if(list.id!==state.activeWatchlistId)return list;
    const symbols=[...list.symbols];
    const source=symbols.indexOf(from),target=symbols.indexOf(to);
    if(source<0||target<0||source===target)return list;
    symbols.splice(source,1);symbols.splice(target,0,from);
    return {...list,symbols};
  })})),
}),{
  name:'aurevia-live-market-watchlists',
  storage:createJSONStorage(()=>({
    getItem:name=>localStorage.getItem(getScopedStorageKey(name)),
    setItem:(name,value)=>localStorage.setItem(getScopedStorageKey(name),value),
    removeItem:name=>localStorage.removeItem(getScopedStorageKey(name)),
  })),
  partialize:state=>({watchlists:state.watchlists,activeWatchlistId:state.activeWatchlistId,selectedSymbol:state.selectedSymbol}),
  merge:(persistedState,currentState)=>{
    if(!isPersistedWatchlistState(persistedState))return defaultWatchlistState(currentState);
    return {
      ...currentState,
      ...persistedState,
      watchlists:persistedState.watchlists.map(list=>list.id==='market-default'&&list.name==='Mi lista de control'?{...list,name:initialWatchlist.name}:list),
    };
  },
  version:1,
  migrate:persistedState=>{
    if(isPersistedWatchlistState(persistedState)&&persistedState.selectedSymbol==='DJI'){
      return {...persistedState,selectedSymbol:'BTC'};
    }
    return persistedState as Pick<MarketWatchlistState,'watchlists'|'activeWatchlistId'|'selectedSymbol'>;
  },
  skipHydration:true,
}));

export async function setMarketWatchlistUserScope(userId:string|null){
  pendingLegacySnapshot=userId?storedSnapshot('public'):null;
  activeStorageScope=userId?`user:${userId}`:'public';
  await useMarketWatchlists.persist.rehydrate();
}

export function getLegacyMarketWatchlistSnapshot(){
  return pendingLegacySnapshot;
}

export function getMarketWatchlistSnapshot():MarketWatchlistSnapshot{
  const state=useMarketWatchlists.getState();
  return {watchlists:state.watchlists,activeWatchlistId:state.activeWatchlistId,selectedSymbol:state.selectedSymbol};
}

export function applyMarketWatchlistSnapshot(snapshot:MarketWatchlistSnapshot){
  const normalized=normalizeMarketWatchlistSnapshot(snapshot);
  if(!normalized)throw new Error('Invalid saved watchlist state.');
  useMarketWatchlists.setState(normalized);
}

export function getActiveWatchlist(state:MarketWatchlistState){
  return state.watchlists.find(list=>list.id===state.activeWatchlistId)||state.watchlists[0];
}
