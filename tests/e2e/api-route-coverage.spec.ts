import {readFileSync,readdirSync} from 'node:fs';
import {join,relative,resolve,sep} from 'node:path';
import {expect,test} from './fixtures';

const httpMethods=new Set(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS']);

function parseCsvRow(line:string){
	const fields:string[]=[];
	let field='';
	let quoted=false;
	for(let index=0;index<line.length;index++){
		const character=line[index];
		if(character==='"'&&quoted&&line[index+1]==='"'){field+='"';index++}
		else if(character==='"')quoted=!quoted;
		else if(character===','&&!quoted){fields.push(field);field=''}
		else field+=character;
	}
	fields.push(field);
	return fields;
}

function findRouteFiles(directory:string):string[]{
	return readdirSync(directory,{withFileTypes:true}).flatMap(entry=>{
		const path=join(directory,entry.name);
		if(entry.isDirectory())return findRouteFiles(path);
		return entry.isFile()&&entry.name==='route.ts'?[path]:[];
	});
}

function getExportedMethods(source:string):string[]{
	const methods=new Set<string>();
	const declarations=new RegExp(`\\bexport\\s+(?:async\\s+)?(?:function|const)\\s+(${[...httpMethods].join('|')})\\b`,'g');
	for(const match of source.matchAll(declarations)){
		if(match[1])methods.add(match[1]);
	}
	for(const statement of source.matchAll(/\bexport\s*\{([^}]+)\}/g)){
		for(const specifier of (statement[1]||'').split(',')){
			const exportedName=specifier.trim().split(/\s+as\s+/).at(-1);
			if(exportedName&&httpMethods.has(exportedName))methods.add(exportedName);
		}
	}
	return [...methods].sort();
}

const inventory=readFileSync(resolve(process.cwd(),'tests/api-route-inventory.csv'),'utf8')
	.trim()
	.split(/\r?\n/)
	.slice(1)
	.map(parseCsvRow)
	.flatMap(([route,methods])=>methods.split(',').map(method=>({route,method})));

const apiRoot=resolve(process.cwd(),'app/api');
const sourceRoutes=findRouteFiles(apiRoot).flatMap(file=>{
	const route=`/api/${relative(apiRoot,file).split(sep).slice(0,-1).join('/')}`;
	return getExportedMethods(readFileSync(file,'utf8')).map(method=>({route,method}));
});

test('API smoke inventory covers every route handler method',()=>{
	const listed=inventory.map(({route,method})=>`${route}:${method}`).sort();
	const actual=sourceRoutes.map(({route,method})=>`${route}:${method}`).sort();
	expect(listed).toEqual(actual);
});

for(const {route,method} of inventory){
	test(`${method} ${route} safely handles an unauthenticated empty request`,async({request})=>{
		const endpoint=route.replace(/\[(?:\.\.\.)?[^\]]+\]/g,'route-id');
		const response=await request.fetch(endpoint,{
			method,
			...(method==='GET'?{}:{data:{}}),
			maxRedirects:0,
			timeout:15_000,
		});
		const status=response.status();
		expect(status<500||status===503,`${method} ${route} returned HTTP ${status}`).toBe(true);
		if(route.startsWith('/api/admin/')){
			const rejected=[401,403].includes(status)||
				method!=='GET'&&[400,422].includes(status);
			expect(rejected,`${method} ${route} did not reject an anonymous or invalid empty request`).toBe(true);
		}
	});
}
