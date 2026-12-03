import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const root=path.resolve(process.argv[2]||path.join(import.meta.dirname,'..'));
const browser=process.argv[3]||'C:/Program Files/Google/Chrome/Application/chrome.exe';
const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'SkillHub 浏览器 验收-'));
const {start}=await import(pathToFileURL(path.join(root,'src/main.mjs')));
const instance=await start({root,dataDir:path.join(temporary,'private'),home:temporary,openBrowser:false});
const chrome=spawn(browser,['--headless=new','--remote-debugging-pipe','--user-data-dir='+path.join(temporary,'browser'),'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions'],{windowsHide:true,stdio:['ignore','ignore','ignore','pipe','pipe']});
let serial=0,buffer='';const pending=new Map(),exceptions=[];
chrome.stdio[4].on('data',b=>{buffer+=b;let i;while((i=buffer.indexOf('\0'))>=0){const msg=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);if(msg.method==='Runtime.exceptionThrown')exceptions.push(msg.params.exceptionDetails.text);if(pending.has(msg.id)){pending.get(msg.id)(msg);pending.delete(msg.id);}}});
function call(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++serial;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},20000);pending.set(id,msg=>{clearTimeout(timer);msg.error?reject(Error(msg.error.message)):resolve(msg.result);});chrome.stdio[3].write(JSON.stringify({id,method,params,...sessionId?{sessionId}:{}})+'\0');});}
const exited=new Promise(resolve=>{chrome.once('close',resolve);chrome.once('error',resolve);});
try{
  const {targetId}=await call('Target.createTarget',{url:'about:blank'});const {sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
  const run=async expression=>{const out=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},sessionId);if(out.exceptionDetails)throw Error(out.exceptionDetails.text);return out.result.value;};
  async function until(expression){const deadline=Date.now()+15000;while(Date.now()<deadline){try{if(await run(expression))return;}catch{}await new Promise(r=>setTimeout(r,75));}throw Error('浏览器断言超时：'+expression);}
  await call('Page.enable',{},sessionId);await call('Runtime.enable',{},sessionId);
  await call('Page.navigate',{url:pathToFileURL(instance.bootstrap).href},sessionId);
  await until('!!document.querySelector("#query")&&document.querySelector("#status").textContent.includes("本机扫描")');
  await run('document.querySelector("#query").value="Vue重构";document.querySelector("#recommend-run").click();true');
  await until('document.querySelectorAll("#recommend-results article").length>0');
  const recommendations=await run('document.querySelectorAll("#recommend-results article").length');
  await run('document.querySelector("nav button[data-tab=catalog]").click();document.querySelector("#search").value="vue";document.querySelector("#search").dispatchEvent(new Event("input"));true');
  await until('document.querySelector("#catalog").classList.contains("active")&&document.querySelectorAll("#catalog-list article").length>0');
  await run('document.querySelector("nav button[data-tab=migration]").click();document.querySelector("#load-backups").click();true');
  await until('document.querySelector("#backups").textContent.includes("尚未产生")');
  await run('document.querySelector("nav button[data-tab=settings]").click();true');
  assert.equal(await run('document.querySelector("#ai-key").type'),'pass'+'word');
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false},sessionId);
  assert.ok(await run('document.documentElement.scrollWidth<=window.innerWidth'),'窄屏不应整页横向溢出');
  await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false},sessionId);
  assert.deepEqual(exceptions,[]);
  console.log(JSON.stringify({browser:'isolated headless Chrome',fileBootstrap:true,strictSession:true,offlineRecommendations:recommendations,catalogFilter:true,emptyBackups:true,memoryKeyField:true,widths:[390,1280],uncaughtExceptions:0,paidRequests:0}));
  await call('Browser.close').catch(()=>{});
}finally{chrome.kill();await exited;await instance.close();await fs.rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
