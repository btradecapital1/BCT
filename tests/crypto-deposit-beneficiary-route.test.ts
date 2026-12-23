import {AccountMode,WithdrawalDestinationType} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),userFindUnique:vi.fn(),transaction:vi.fn(),
	findMany:vi.fn(),create:vi.fn(),auditCreate:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({authFailureStatus:()=>null,requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	withdrawalDestination:{findMany:mocks.findMany},
	$transaction:mocks.transaction,
}}));
vi.mock('@/lib/request-security',()=>({isAllowedMutationOrigin:()=>true}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:vi.fn()}));
vi.mock('@/lib/withdrawal-beneficiary',()=>({
	encryptCryptoDepositBeneficiary:(details:Record<string,unknown>)=>({ciphertext:JSON.stringify(details),iv:'iv',authTag:'tag'}),
	decryptCryptoDepositBeneficiary:(row:{ciphertext:string})=>JSON.parse(row.ciphertext),
}));

import {POST} from '@/app/api/wallet/crypto-beneficiaries/route';

describe('crypto deposit beneficiary creation',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE'});
		mocks.create.mockResolvedValue({id:'crypto-beneficiary-1',nickname:'Main wallet',maskedLabel:'BTC · bc1…123456'});
		mocks.auditCreate.mockResolvedValue({});
		mocks.findMany.mockResolvedValue([]);
		mocks.transaction.mockImplementation(async(callback:(tx:unknown)=>Promise<unknown>)=>{
			const tx={
				user:{findUnique:mocks.userFindUnique},
				withdrawalDestination:{findMany:mocks.findMany,update:vi.fn(),create:mocks.create},
				auditLog:{create:mocks.auditCreate},
			};
			return callback(tx);
		});
	});

	it('creates a reusable crypto source beneficiary for a REAL account',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/wallet/crypto-beneficiaries',{
			method:'POST',
			headers:{origin:'https://aurevia.test','content-type':'application/json'},
			body:JSON.stringify({label:'Main wallet',cryptocurrency:'BTC',network:'Bitcoin',walletAddress:'bc1qexamplewalletaddress123456',preferred:true}),
		}));
		const body=await response.json();

		expect(response.status).toBe(201);
		expect(body.beneficiary).toMatchObject({id:'crypto-beneficiary-1',nickname:'Main wallet'});
		expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
			userId:'user-1',accountMode:AccountMode.REAL,type:WithdrawalDestinationType.CRYPTOCURRENCY,
			nickname:'Main wallet',network:'Bitcoin',asset:'BTC',
		})}));
		expect(mocks.auditCreate).toHaveBeenCalledOnce();
	});

	it('rejects invalid wallet beneficiary details',async()=>{
		const response=await POST(new Request('https://aurevia.test/api/wallet/crypto-beneficiaries',{
			method:'POST',
			headers:{origin:'https://aurevia.test','content-type':'application/json'},
			body:JSON.stringify({label:'',cryptocurrency:'BTC',network:'Bitcoin',walletAddress:'short'}),
		}));
		expect(response.status).toBe(400);
		expect(mocks.create).not.toHaveBeenCalled();
	});
});
