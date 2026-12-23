import {describe,expect,it} from 'vitest';
import {readBoundedRequestBody} from '@/lib/funding-evidence';

describe('bounded funding evidence request body',()=>{
	it('accepts a body at the configured limit',async()=>{
		const request=new Request('https://aurevia.example.test/upload',{method:'POST',body:new Uint8Array([1,2,3])});
		await expect(readBoundedRequestBody(request,3)).resolves.toEqual(new Uint8Array([1,2,3]));
	});

	it('rejects an oversized declared body without reading it',async()=>{
		const request=new Request('https://aurevia.example.test/upload',{
			method:'POST',
			headers:{'content-length':'9'},
			body:new Uint8Array([1,2,3]),
		});
		await expect(readBoundedRequestBody(request,8)).rejects.toMatchObject({status:413});
	});

	it('rejects a chunked body that exceeds the limit',async()=>{
		const request=new Request('https://aurevia.example.test/upload',{
			method:'POST',
			headers:{'content-type':'multipart/form-data; boundary=test'},
			body:new ReadableStream<Uint8Array>({
				start(controller){
					controller.enqueue(new Uint8Array(5));
					controller.enqueue(new Uint8Array(4));
					controller.enqueue(new Uint8Array(20));
					controller.close();
				},
			}),
			duplex:'half',
		} as RequestInit&{duplex:'half'});
		await expect(readBoundedRequestBody(request,8)).rejects.toMatchObject({status:413});
	});
});
