import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({managedNoticeFindFirst:vi.fn(),managedNoticeFindMany:vi.fn()}));

vi.mock('@/lib/db',()=>({db:{managedNotice:{findFirst:mocks.managedNoticeFindFirst,findMany:mocks.managedNoticeFindMany}}}));

import {getCurrentMandatoryTermsDocument,getCurrentPublishedPolicyDocuments} from '@/lib/managed-notice-policy';

describe('managed notice policy queries',()=>{
	beforeEach(()=>vi.clearAllMocks());

	it('loads the published terms fields rendered by the public terms page',async()=>{
		const publishedAt=new Date('2026-11-10T12:00:00.000Z');
		const terms={title:'Terms v2',content:'Reviewed terms.',version:'v2',publishedAt,updatedAt:publishedAt};
		mocks.managedNoticeFindFirst.mockResolvedValue(terms);

		await expect(getCurrentMandatoryTermsDocument()).resolves.toEqual(terms);
		expect(mocks.managedNoticeFindFirst).toHaveBeenCalledWith(expect.objectContaining({
			where:expect.objectContaining({
				type:'TERMS',status:'PUBLISHED',enabled:true,visibility:'MANDATORY_ACCEPTANCE',
			}),
			select:{title:true,content:true,version:true,publishedAt:true,updatedAt:true},
		}));
	});

	it('loads current user-visible policy documents for the centralized policy page',async()=>{
		mocks.managedNoticeFindMany.mockResolvedValue([]);

		await expect(getCurrentPublishedPolicyDocuments()).resolves.toEqual([]);
		expect(mocks.managedNoticeFindMany).toHaveBeenCalledWith(expect.objectContaining({
			where:expect.objectContaining({
				type:{in:['TERMS','PRIVACY','RISK_DISCLOSURE','AML_KYC','DEPOSIT_WITHDRAWAL','PLATFORM_USAGE','COOKIE_POLICY','TRADING_AGREEMENT']},
				status:'PUBLISHED',enabled:true,visibility:{in:['USERS','MANDATORY_ACCEPTANCE']},
			}),
			orderBy:[{type:'asc'},{publishedAt:'desc'},{createdAt:'desc'}],
			select:{type:true,title:true,content:true,version:true,publishedAt:true,startsAt:true,endsAt:true},
		}));
	});
});
