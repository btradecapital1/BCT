'use client';

import {useEffect,useRef,useState,type ChangeEvent,type FormEvent} from 'react';
import Image from 'next/image';
import {useLocale} from '@/lib/i18n-context';
import {fetchWithTimeout} from '@/lib/client-fetch';

const maxScreenshotBytes=5*1024*1024;
const screenshotExtensions:Record<string,readonly string[]>={
	'image/jpeg':['jpg','jpeg'],
	'image/png':['png'],
	'image/webp':['webp'],
};

export function validateDepositScreenshotSelection(file:Pick<File,'name'|'size'|'type'>){
	if(file.size===0)return 'Choose a non-empty screenshot.';
	if(file.size>maxScreenshotBytes)return 'Screenshot evidence must be 5 MB or smaller.';
	const extension=/\.([A-Za-z0-9]+)$/.exec(file.name.trim())?.[1]?.toLowerCase();
	return extension&&screenshotExtensions[file.type.toLowerCase()]?.includes(extension)
		?null
		:'Choose a matching PNG, JPEG, or WebP screenshot.';
}

export default function DepositEvidenceUploader({requestId,onUploaded}:{requestId:string;onUploaded:()=>Promise<void>}){
	const {translate}=useLocale();
	const inputRef=useRef<HTMLInputElement>(null);
	const [file,setFile]=useState<File|null>(null);
	const [previewUrl,setPreviewUrl]=useState<string|null>(null);
	const [uploading,setUploading]=useState(false);
	const [error,setError]=useState('');
	const [status,setStatus]=useState('');

	useEffect(()=>{
		if(!file){
			setPreviewUrl(null);
			return;
		}
		const url=URL.createObjectURL(file);
		setPreviewUrl(url);
		return()=>URL.revokeObjectURL(url);
	},[file]);

	function selectFile(event:ChangeEvent<HTMLInputElement>){
		const selected=event.currentTarget.files?.[0]||null;
		setError('');
		setStatus('');
		if(!selected){
			setFile(null);
			return;
		}
		const validationError=validateDepositScreenshotSelection(selected);
		if(validationError){
			setFile(null);
			event.currentTarget.value='';
			setError(validationError);
			return;
		}
		setFile(selected);
	}

	async function upload(event:FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!file||uploading)return;
		setUploading(true);
		setError('');
		setStatus('');
		try{
			const body=new FormData();
			body.append('file',file,file.name);
			const response=await fetchWithTimeout(`/api/wallet/${encodeURIComponent(requestId)}/receipt`,{method:'POST',body},30_000);
			const result=await response.json() as {error?:unknown;receiptUploaded?:unknown;fundsCredited?:unknown};
			if(!response.ok)throw new Error(typeof result.error==='string'?result.error:translate('receiptUploadFailed'));
			if(result.receiptUploaded!==true||result.fundsCredited!==false)throw new Error(translate('receiptUploadFailed'));
			setFile(null);
			if(inputRef.current)inputRef.current.value='';
			setStatus(translate('receiptUploaded'));
			await onUploaded();
		}catch(exception){
			setError(exception instanceof Error?exception.message:translate('receiptUploadFailed'));
		}finally{
			setUploading(false);
		}
	}

	return <form className="mt-4 grid gap-3" onSubmit={event=>void upload(event)}>
		<label className="account-label">
			{translate('paymentScreenshotEvidence')}
			<input ref={inputRef} className="input mt-2" type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={selectFile} disabled={uploading}/>
		</label>
		<p className="text-xs muted">{translate('screenshotEvidenceHint')}</p>
		{file&&previewUrl&&<figure className="max-w-sm overflow-hidden rounded-xl border border-white/10 bg-black/20 p-2">
			<Image className="max-h-64 w-full object-contain" src={previewUrl} alt={translate('paymentScreenshotEvidence')} width={1200} height={800} unoptimized/>
			<figcaption className="mt-2 truncate text-xs muted">{file.name}</figcaption>
		</figure>}
		{error&&<p className="wallet-feedback is-error" role="alert">{error}</p>}
		{status&&<p className="wallet-feedback" role="status">{status}</p>}
		<button className="btn w-fit bg-gold text-black" type="submit" disabled={!file||uploading}>
			{uploading?translate('uploading'):translate('uploadReceipt')}
		</button>
	</form>;
}
