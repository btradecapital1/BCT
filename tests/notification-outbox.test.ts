import {describe,expect,it,vi} from 'vitest';
import {NotificationType} from '@prisma/client';
import {createNotification} from '@/lib/notifications';

describe('notification push outbox idempotency',()=>{
	it('uses the in-app notification id as the unique push event identity',async()=>{
		const notificationUpsert=vi.fn().mockResolvedValue({id:'notification-1'});
		const outboxUpsert=vi.fn().mockResolvedValue({});
		const deliveryCreateMany=vi.fn().mockResolvedValue({count:2});
		const tx={notification:{upsert:notificationUpsert},pushOutbox:{upsert:outboxUpsert},notificationDelivery:{createMany:deliveryCreateMany}} as never;
		const event={
			userId:'user-1',type:NotificationType.DEPOSIT,title:'Deposit received',message:'Review the request.',
			dedupeKey:'funding:deposit-1:submitted',actionUrl:'/wallet/transactions/deposit-1',
		};
		await createNotification(tx,event);
		await createNotification(tx,event);
		expect(notificationUpsert).toHaveBeenCalledTimes(2);
		expect(outboxUpsert).toHaveBeenNthCalledWith(1,{
			where:{notificationId:'notification-1'},update:{},create:{notificationId:'notification-1',userId:'user-1'},
		});
		expect(outboxUpsert).toHaveBeenNthCalledWith(2,{
			where:{notificationId:'notification-1'},update:{},create:{notificationId:'notification-1',userId:'user-1'},
		});
		expect(deliveryCreateMany).toHaveBeenCalledTimes(2);
		expect(deliveryCreateMany).toHaveBeenCalledWith({data:[
			{notificationId:'notification-1',userId:'user-1',channel:'EMAIL'},
			{notificationId:'notification-1',userId:'user-1',channel:'SMS'},
		],skipDuplicates:true});
	});
});
