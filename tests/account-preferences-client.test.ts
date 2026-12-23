import {afterEach,describe,expect,it,vi} from 'vitest';
import {saveAccountPreferences} from '@/lib/account-preferences-client';

function jsonResponse(body:unknown,status=200){
	return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
}

describe('account preference client',()=>{
	afterEach(()=>vi.unstubAllGlobals());

	it('refreshes and retries after a concurrent account update',async()=>{
		const fetchMock=vi.fn()
			.mockResolvedValueOnce(jsonResponse({revision:2,state:null}))
			.mockResolvedValueOnce(jsonResponse({error:'Conflict'},409))
			.mockResolvedValueOnce(jsonResponse({revision:3,state:null}))
			.mockResolvedValueOnce(jsonResponse({revision:4,state:null}));
		vi.stubGlobal('fetch',fetchMock);

		await saveAccountPreferences('preference-revision-test-user',{
			appearancePreferences:{accent:'blue',textSize:'lg',uiStyle:'soft'},
		});

		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({revision:2});
		expect(JSON.parse(fetchMock.mock.calls[3][1].body)).toMatchObject({revision:3});
	});
});
