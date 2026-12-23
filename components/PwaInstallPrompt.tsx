'use client';

import {useEffect} from 'react';

export default function PwaInstallPrompt(){
	useEffect(()=>{
		if(typeof window==='undefined')return;
		let cancelled=false;
		let registration:ServiceWorkerRegistration|null=null;
		const refreshServiceWorker=()=>{
			if(document.visibilityState!=='visible'||!registration)return;
			void registration.update().catch(error=>{
				console.error('BtradeCapital service worker refresh failed.',error);
			});
		};
		const serviceWorkers='serviceWorker' in navigator?navigator.serviceWorker:null;
		const serviceWorkersAvailable=Boolean(
			serviceWorkers
			&&typeof serviceWorkers.addEventListener==='function'
			&&typeof serviceWorkers.register==='function',
		);
		window.addEventListener('online',refreshServiceWorker);
		document.addEventListener('visibilitychange',refreshServiceWorker);

		if(serviceWorkersAvailable&&serviceWorkers){
			void serviceWorkers.register('/sw.js',{updateViaCache:'none'})
				.then(serviceWorkerRegistration=>{
					if(cancelled||!serviceWorkerRegistration||typeof serviceWorkerRegistration.addEventListener!=='function')return;
					registration=serviceWorkerRegistration;
					void serviceWorkers.ready.then(readyRegistration=>{
						const resourceUrls=performance.getEntriesByType('resource').flatMap(resource=>{
							const url=new URL(resource.name,window.location.href);
							const publicAsset=url.pathname==='/aurevia-logo.png'||url.pathname.startsWith('/icons/')
								||url.pathname.startsWith('/images/')||url.pathname.startsWith('/fonts/')
								||url.pathname.startsWith('/_next/static/');
							return url.origin===window.location.origin&&publicAsset
								&&/\.(?:css|woff2?|ttf|otf|eot|png|jpe?g|webp|svg|ico|js)$/.test(url.pathname)?[url.href]:[];
						});
						const urls=Array.from(new Set(resourceUrls)).slice(0,100);
						if(urls.length)readyRegistration.active?.postMessage({type:'AUREVIA_CACHE_ASSETS',urls});
					}).catch(error=>{
						console.error('Unable to warm BtradeCapital static assets for offline use.',error);
					});
					void serviceWorkerRegistration.update().catch(error=>{
						console.error('BtradeCapital service worker update check failed.',error);
					});
				})
				.catch(error=>{
					console.error('Service worker registration failed.',error);
				});
		}

		return()=>{
			cancelled=true;
			window.removeEventListener('online',refreshServiceWorker);
			document.removeEventListener('visibilitychange',refreshServiceWorker);
		};
	},[]);

	return null;
}
