import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { safeText, containsSecret, idFor, readBounded } from '../src/security.mjs';
export async function buildSeed(inventory,directory,approved={}) {
  const result=[],seen=new Set();await fs.mkdir(path.join(directory,'licenses'),{recursive:true});
  for(const row of inventory.rows||[]) {
    const group=row.group==='ecc-commands'?'ecc':row.group,license=approved[group];if(!license)continue;
    const key=[row.host,row.invocation].join(':');if(seen.has(key))continue;seen.add(key);
    if(containsSecret(row.description)||containsSecret(row.zh))continue;
    result.push({id:idFor('seed',key),host:row.host,name:row.name,invocation:row.invocation,group:row.group,description:safeText(row.description),zh:safeText(row.zh),version:row.version||'',license:license.license,origin:license.source,status:'reference',transferable:false});
  }
  for(const [group,license]of Object.entries(approved))await fs.writeFile(path.join(directory,'licenses',group+'.txt'),license.text);
  await fs.writeFile(path.join(directory,'seed.json'),JSON.stringify(result,null,2));return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  const input=process.argv[2],out=process.argv[3]||path.resolve(import.meta.dirname,'../data');if(!input)throw new Error('请提供现有 inventory.json 路径');
  const inventory=JSON.parse((await readBounded(input,32*1024**2)).toString('utf8')),approved={};
  for(const group of ['ecc','ponytail','hallmark','superpowers','mattpocock-skills']) {
    const row=inventory.rows.find(r=>r.host==='claude'&&r.group===group&&r.path);
    if(!row)continue;let dir=path.dirname(row.path.startsWith('~/')?path.join(os.homedir(),row.path.slice(2)):row.path);
    for(let i=0;i<7;i++,dir=path.dirname(dir)) {
      let found=false;for(const file of ['LICENSE','LICENSE.md','LICENSE.txt'])try{const text=(await readBounded(path.join(dir,file),128*1024)).toString('utf8');if(text.includes('Permission is hereby granted, free of charge')){approved[group]={license:'MIT',text,source:group};found=true;break;}}catch(e){if(e.code!=='ENOENT')throw e;}
      if(found)break;
    }
  }
  const rows=await buildSeed(inventory,out,approved);console.log('可分发说明记录：'+rows.length+'；许可来源：'+Object.keys(approved).join('、'));
}
