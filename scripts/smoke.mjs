import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
export async function smokePortable(root) {
  root=path.resolve(root);
  const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'SkillHub 中文 空格 smoke-'));
  const dataDir=path.join(temporary,'private');await fs.mkdir(dataDir);
  const env={SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,TEMP:temporary,TMP:temporary,PATH:path.join(process.env.SystemRoot,'System32'),USERPROFILE:temporary,HOME:temporary,LOCALAPPDATA:path.join(temporary,'AppData/Local'),SKILLHUB_DATA_DIR:dataDir};
  const child=spawn(path.join(root,'runtime/node.exe'),[path.join(root,'bootstrap.mjs'),'--no-browser'],{cwd:temporary,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='',exit=false,startError;
  child.stdout.on('data',b=>{output=(output+b).slice(-4096);});child.stderr.on('data',b=>{output=(output+b).slice(-4096);});
  child.once('error',e=>{startError=e;});const closed=new Promise(resolve=>child.once('close',()=>{exit=true;resolve();}));
  try {
    const bootstrap=path.join(dataDir,'open-'+child.pid+'.html');let html;
    const deadline=Date.now()+25000;
    while(Date.now()<deadline){
      if(startError)throw startError;if(exit)throw new Error('便携启动提前结束：'+output);
      try{html=await fs.readFile(bootstrap,'utf8');if(html.includes('</form>'))break;}catch(e){if(e.code!=='ENOENT')throw e;}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.ok(html?.includes('</form>'),'未生成安全启动文件');
    const base=html.match(/action="(http:\/\/127\.0\.0\.1:\d+)\/bootstrap"/)?.[1];const token=html.match(/name="token" value="([a-f0-9]+)"/)?.[1];assert.ok(base&&token);
    const get=(route,headers={})=>fetch(base+route,{headers,signal:AbortSignal.timeout(20000)});
    assert.equal((await get('/api/state')).status,401);
    const boot=await fetch(base+'/bootstrap',{method:'POST',body:new URLSearchParams({token}),redirect:'manual',signal:AbortSignal.timeout(10000)});assert.equal(boot.status,200);
    const cookie=boot.headers.get('set-cookie').split(';')[0];const stateResponse=await get('/api/state',{cookie});assert.equal(stateResponse.status,200);const state=await stateResponse.json();
    for(const [route,type]of [['/','text/html'],['/app.js','text/javascript'],['/styles.css','text/css']]){const r=await get(route,{cookie});assert.equal(r.status,200);assert.ok(r.headers.get('content-type').includes(type));assert.ok((await r.text()).length>100);}
    assert.equal((await get('/no-such-file',{cookie})).status,404);
    const post=async(route,body)=>{const r=await fetch(base+'/api/'+route,{method:'POST',headers:{cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':state.csrf},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});assert.equal(r.status,200,route);return r.json();};
    const result=await post('recommend',{query:'Vue重构'});assert.equal(result.mode,'offline');assert.ok(result.results.length>0);
    assert.equal((await post('recommend',{query:'xyzzqv9988'})).results.length,0);
    assert.equal((await post('ai',{query:'Vue重构',consent:true})).mode,'offline');
    const reference=state.catalog.items.find(i=>i.kind==='reference');assert.ok(reference);
    await post('translation',{id:reference.id,text:'便携验收中文说明',consent:true});
    const refreshed=await (await get('/api/state',{cookie})).json();assert.equal(refreshed.catalog.items.find(i=>i.id===reference.id).zh,'便携验收中文说明');
    const backups=await post('backups',{});assert.equal(backups.entries.length,0);
    return {version:state.version,referenceItems:state.catalog.items.filter(i=>i.kind==='reference').length,recommendations:result.results.length,unknownVersionsReadOnly:state.catalog.clients.every(c=>!c.writable),paidRequests:0,systemNodeUsed:false};
  } finally {if(!exit)child.kill();await closed;await fs.rm(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)console.log(JSON.stringify(await smokePortable(process.argv[2]||path.resolve(import.meta.dirname,'..'))));
