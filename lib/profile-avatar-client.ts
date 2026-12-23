import {decryptProfilePhoto} from '@/lib/file-encryption';
import {getEncryptionPrivateKey} from '@/lib/browser-encryption-key-store';

const encryptedAvatarMime='application/vnd.aurevia.encrypted-avatar';

export async function resolveProfileAvatarResponse(response:Response,ownerId:string,readerId=ownerId){
	if(!response.ok)throw new Error('Unable to load profile photo.');
	if(response.headers.get('content-type')?.split(';')[0]!==encryptedAvatarMime){
		const result=await response.json() as {url?:unknown};
		return typeof result.url==='string'?{url:result.url,objectUrl:false}:{url:'',objectUrl:false};
	}
	const version=Number(response.headers.get('x-aurevia-avatar-version'));
	const wrappedKey=response.headers.get('x-aurevia-avatar-key');
	if(version!==1||!wrappedKey)throw new Error('Encrypted profile photo metadata is invalid.');
	const privateKey=await getEncryptionPrivateKey(readerId,version);
	if(!privateKey)throw new Error('Set up or recover file encryption in Settings to view this private photo.');
	const ciphertext=new Uint8Array(await response.arrayBuffer());
	const plaintext=await decryptProfilePhoto(ciphertext,ownerId,wrappedKey,privateKey);
	return {url:URL.createObjectURL(new Blob([plaintext],{type:'image/webp'})),objectUrl:true};
}

export const profileAvatarUpdatedEvent='aurevia:profile-avatar-updated';

export function notifyProfileAvatarUpdated(userId:string){
	window.dispatchEvent(new CustomEvent(profileAvatarUpdatedEvent,{detail:{userId}}));
}

export function profileAvatarRequestUrl(userId:string,ownAvatar:boolean){
	return ownAvatar?'/api/profile/avatar':`/api/profile/avatar?userId=${encodeURIComponent(userId)}`;
}
