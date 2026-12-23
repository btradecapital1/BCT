import type {LiveMarketAsset} from '@/lib/live-market';

export type MarketProviderId='twelveData'|'alpaca'|'tiingo'|'massive'|'finnhub'|'alphaVantage'|'fmp'|'binance'|'coingecko'|'yahoo';

const providerSymbols:Partial<Record<MarketProviderId,Record<string,string>>>={
	twelveData:{
		BTC:'BTC/USD',ETH:'ETH/USD',SOL:'SOL/USD',XRP:'XRP/USD',BNB:'BNB/USD',DOGE:'DOGE/USD',
	},
	binance:{BTC:'BTCUSDT',ETH:'ETHUSDT',SOL:'SOLUSDT',XRP:'XRPUSDT',BNB:'BNBUSDT',DOGE:'DOGEUSDT'},
	massive:{BTC:'X:BTC-USD',ETH:'X:ETH-USD',SOL:'X:SOL-USD',XRP:'X:XRP-USD',BNB:'X:BNB-USD',DOGE:'X:DOGE-USD'},
	yahoo:{
		DJI:'^DJI',SPX:'^GSPC',NASDAQ:'^IXIC',SP100:'^OEX',NDX:'^NDX',DAX:'^GDAXI',IBEX:'^IBEX',NIKKEI:'^N225',
	},
};

export function resolveMarketSymbol(asset:LiveMarketAsset,provider:MarketProviderId){
	const mapped=providerSymbols[provider]?.[asset.id];
	if(mapped)return mapped;
	if(asset.type==='FOREX'){
		const pair=asset.ticker.replace(/=.*/,'');
		if(provider==='twelveData'||provider==='alphaVantage')return `${pair.slice(0,3)}/${pair.slice(3,6)}`;
		if(provider==='fmp')return asset.ticker.replace(/=X$/,'');
	}
	return asset.ticker;
}

export function eligibleMarketProviders(asset:LiveMarketAsset):MarketProviderId[]{
	if(asset.type==='CRYPTO')return asset.currency==='USDT'
		?['binance','twelveData','coingecko','massive','alpaca','yahoo']
		:['twelveData','coingecko','massive','alpaca','yahoo'];
	if(asset.type==='FOREX')return ['twelveData','alphaVantage','massive','fmp','yahoo'];
	if(asset.type==='INDEX')return ['fmp','massive','twelveData','yahoo'];
	return ['alpaca','twelveData','massive','finnhub','tiingo','alphaVantage','fmp','yahoo'];
}
