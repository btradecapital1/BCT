import type {Instrument} from '@prisma/client';
import {db} from './db';

export type MarketDataMode='LIVE'|'UNAVAILABLE';
export type MarketUpdate={symbol:string;price:number;change:number;source:string;dataMode:MarketDataMode;lastUpdatedAt:string};
export interface MarketDataProvider{
	source:string;
	dataMode:MarketDataMode;
	getInstruments():Promise<Instrument[]>;
	tick():Promise<MarketUpdate[]>;
}

const instrumentCatalog:MarketDataProvider={
	source:'External market data unavailable',
	dataMode:'UNAVAILABLE',
	getInstruments(){return db.instrument.findMany({where:{enabled:true},orderBy:{symbol:'asc'}});},
	async tick(){return [];},
};

let activeProvider:MarketDataProvider=instrumentCatalog;

export function setMarketDataProvider(provider:MarketDataProvider){activeProvider=provider;}
export function getMarketDataProvider(){return activeProvider;}

export async function getMarket(){
	const provider=getMarketDataProvider();
	const instruments=await provider.getInstruments();
	return instruments.map(instrument=>({
		...instrument,
		source:provider.source,
		dataMode:provider.dataMode,
		marketStatus:provider.dataMode==='UNAVAILABLE'?'UNAVAILABLE':'PROVIDER REPORTED',
		lastUpdatedAt:instrument.updatedAt,
	}));
}

export async function tickMarkets(){return getMarketDataProvider().tick();}
