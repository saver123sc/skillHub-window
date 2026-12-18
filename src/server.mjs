import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { scanCatalog, publicItem, detectVersions } from './catalog.mjs';
import { recommend } from './recommend.mjs';
import { analyzeCandidates, endpoint, refineQuery, searchGithubPlugins, translateDescription } from './ai.mjs';
import { applyPlan, deleteGroup, deleteItem, exportBundle, groupOf, installGithubPlugin, planMigration, validateBundle, connectorPlan } from './migration.mjs';
import { inspectRelease, stageRelease, versionTuple } from './updater.mjs';
import { getSchedule, setSchedule, runDailyUpdate, validTime, DEFAULT_TIME } from './auto-update.mjs';
import { planLocalization } from './localization.mjs';
import { assertInside, containsSecret, fail, plain, readBounded, requireConsent, safeText } from './security.mjs';
const nonce=()=>randomBytes(32).toString('hex');
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export async function createApp({store,home,root,versions:providedVersions,seed:providedSeed,updateRoot,autoUpdateDeps={}}={}) {
  const {version}=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));versionTuple(version);
  let settings=await store.read('settings',{workspaces:[],extraRoots:[]});
  let translations=await store.read('translations',{});let aiConfig={};let aiSavedInCookie=false;let catalog=null;let scanInProgress;const plans=new Map();const releases=new Map();
  let cookieKeyHex=(await store.read('cookie-key',null))?.key;
  if(!cookieKeyHex||!/^[0-9a-f]{64}$/u.test(cookieKeyHex)){cookieKeyHex=randomBytes(32).toString('hex');await store.write('cookie-key',{key:cookieKeyHex});}
  const cookieKey=Buffer.from(cookieKeyHex,'hex');
  const readCookie=(req,name)=>req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
  const sealAi=cfg=>{const iv=randomBytes(12);const c=createCipheriv('aes-256-gcm',cookieKey,iv);const enc=Buffer.concat([c.update(JSON.stringify(cfg),'utf8'),c.final()]);return `${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;};
  const openAi=val=>{try{const [iv,tag,enc]=String(val||'').split('.');if(!iv||!tag||!enc)return null;const d=createDecipheriv('aes-256-gcm',cookieKey,Buffer.from(iv,'base64url'));d.setAuthTag(Buffer.from(tag,'base64url'));const obj=JSON.parse(Buffer.concat([d.update(Buffer.from(enc,'base64url')),d.final()]).toString('utf8'));return plain(obj)&&obj.key&&obj.baseURL&&obj.model&&['openai','anthropic'].includes(obj.protocol)?obj:null;}catch{return null;}};
  let seed=providedSeed||[];if(!providedSeed)try{seed=JSON.parse((await fs.readFile(path.join(root,'data/seed.json'))).toString('utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const versions=providedVersions||await detectVersions(home);const bootstrapToken=nonce(),session=nonce(),csrf=nonce();let booted=false;
  const scheduleOps={get:autoUpdateDeps.getSchedule||getSchedule,set:autoUpdateDeps.setSchedule||setSchedule,run:autoUpdateDeps.runDailyUpdate||runDailyUpdate};
  const updateScript=path.join(root,'scripts','daily-update.mjs');
  async function autoUpdateState(){return {schedule:await scheduleOps.get(),last:await store.read('daily-last',null),defaultTime:DEFAULT_TIME};}
  async function scan(){
    if(!scanInProgress){
      const current=scanCatalog({home,versions,seed,translations,workspaces:settings.workspaces||[],extraRoots:settings.extraRoots||[]});
      scanInProgress=current;
      try{
        const result=await current;
        if(scanInProgress===current)catalog=result;
      }finally{if(scanInProgress===current)scanInProgress=null;}
    }else await scanInProgress;
    return catalog||await scan();
  }
  async function ensureScan(){return catalog||await scan();}
  function invalidateCatalog(){catalog=null;scanInProgress=null;}
  function publicCatalog(){return {...catalog,items:catalog.items.map(i=>({...publicItem(i),group:groupOf(i)}))};}
  const server=http.createServer(async(req,res)=>{
    const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
    const send=(status,data,type='application/json; charset=utf-8',extra={})=>{res.writeHead(status,{...headers,'Content-Type':type,...extra});res.end(type.startsWith('application/json')?JSON.stringify(data):data);};
    try {
      if(req.headers.host!==new URL(app.url).host)return send(403,{error:'主机校验失败'});
      const origin=req.headers.origin;
      const url=new URL(req.url,app.url);
      if(origin&&origin!==app.url&&!(url.pathname==='/bootstrap'&&origin==='null'))return send(403,{error:'不允许外部网页访问本机服务'});
      const body=async(limit=2*1024**2,form=false)=>{
        const length=Number(req.headers['content-length']||0);if(length>limit)fail('LIMIT','请求体超过上限');
        const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)fail('LIMIT','请求体超过上限');chunks.push(chunk);}
        const raw=Buffer.concat(chunks).toString('utf8');return form?Object.fromEntries(new URLSearchParams(raw)):JSON.parse(raw||'{}');
      };
      if(url.pathname==='/bootstrap'&&req.method==='POST') {
        const b=await body(1024,true);if(booted||!equal(b.token,bootstrapToken))return send(403,{error:'启动链接已使用或不正确，请重新启动工具'});
        // A same-origin document breaks the file-to-HTTP redirect chain so Strict cookies work.
        booted=true;res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8','Set-Cookie':`skillhub=${session}; HttpOnly; SameSite=Strict; Path=/`});
        return res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>授权成功</title><p>正在进入本机技能管家。如未自动跳转，<a href="/">点击进入</a>。</p></html>');
      }
      const cookie=readCookie(req,'skillhub');
      if(!equal(cookie,session))return send(401,{error:'请使用本机启动脚本打开，当前浏览器尚未授权'});
      if(!aiConfig.key){const saved=openAi(readCookie(req,'skillhub_ai'));if(saved){aiConfig=saved;aiSavedInCookie=true;}}
      if(req.method==='GET'&&!url.pathname.startsWith('/api/')) {
        const files={'/':'index.html','/app.js':'app.js','/styles.css':'styles.css'};const file=files[url.pathname];if(!file)return send(404,{error:'页面不存在'});
        const bytes=await fs.readFile(path.join(root,'public',file));return send(200,bytes,file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8');
      }
      if(req.method==='GET'&&url.pathname==='/api/state') {await ensureScan();return send(200,{csrf,version,settings,catalog:publicCatalog(),ai:{configured:!!aiConfig.key,protocol:aiConfig.protocol,baseURL:aiConfig.baseURL,model:aiConfig.model,savedInCookie:aiSavedInCookie},support:versions,autoUpdate:await autoUpdateState()});}
      if(req.method!=='POST')return send(404,{error:'接口不存在'});
      if(!equal(req.headers['x-csrf-token'],csrf)||origin!==app.url)return send(403,{error:'操作来源或会话校验失败'});
      if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(415,{error:'只接受 JSON'});
      const b=await body(url.pathname==='/api/import'?192*1024**2:2*1024**2);
      if(!plain(b))fail('INPUT','请求必须为对象');
      const previewSettings=settings;
      const keepPlan=p=>{if(settings!==previewSettings)fail('CHANGED','扫描范围已更新，请重新预览');if(plans.size>30)plans.clear();plans.set(p.id,p);return planView(p);};
      switch(url.pathname) {
        case '/api/scan':await scan();return send(200,publicCatalog());
        case '/api/recommend':{const c=await ensureScan();const results=recommend(c.items,b.query,{host:b.host||'',installedOnly:b.installedOnly===true});return send(200,{mode:'offline',results:results.map(r=>({...r,score:r.rating,item:publicItem(r.item)}))});}
        case '/api/settings':{
          requireConsent(b.consent);const next={workspaces:b.workspaces||[],extraRoots:b.extraRoots||[]};
          for(const key of ['workspaces','extraRoots']){if(!Array.isArray(next[key])||next[key].length>20)fail('INPUT','扫描目录最多20个');for(const p of next[key]){if(typeof p!=='string'||!path.isAbsolute(p)||p.length>1024||path.parse(p).root===p)fail('PATH','请选择具体本地目录，不能扫描整盘');await assertInside(p,p);}}
          await store.exclusive(async()=>{await store.write('settings',next);settings=next;plans.clear();invalidateCatalog();});
          return send(200,{message:'扫描范围已保存'});
        }
        case '/api/export':{const c=await ensureScan();const bundle=await exportBundle(c.items,b.ids,b.consent,{skipUnavailable:b.skipUnavailable===true});return send(200,bundle);}
        case '/api/import':{validateBundle(b.bundle);const p=await planMigration(b.bundle,b.host,{home,versions,workspace:selectedWorkspace(b.workspace,settings)});return send(200,keepPlan(p));}
        case '/api/localization-preview': {
          const {plan,report}=await planLocalization({home,scope:b.scope});
          return send(200,{...keepPlan(plan),...report});
        }
        case '/api/connector-plan':{const p=await connectorPlan(b.host,b.name,b.definition,{home,versions,workspace:selectedWorkspace(b.workspace,settings)});return send(200,keepPlan(p));}
        case '/api/apply':{const p=plans.get(b.id);if(!p)fail('PLAN','计划已失效，请重新预览');const result=await applyPlan(p,b.consent,store);plans.delete(b.id);invalidateCatalog();return send(200,result);}
        case '/api/backups':{const entries=await store.read('journal',[]);return send(200,{entries:entries.map(({id,file,state,createdAt})=>({id,file,state,createdAt}))});}
        case '/api/restore':requireConsent(b.consent);{const result=await store.restore(b.id);invalidateCatalog();return send(200,result);}
        case '/api/translation':{
          requireConsent(b.consent);
          await store.exclusive(async()=>{
            const item=(await ensureScan()).items.find(i=>i.id===b.id);
            if(!item||typeof b.text!=='string'||b.text.length>20000||containsSecret(b.text))fail('INPUT','条目或中文说明不合法');
            if(b.hash!==undefined&&b.hash!==item.hash)fail('CHANGED','原始说明已变化，请刷新后重新编辑');
            const next={...translations,[item.id]:{hash:item.hash,text:b.text}};
            await store.write('translations',next);translations=next;invalidateCatalog();
          });
          return send(200,{message:'说明已保存，原技能未修改'});
        }
        case '/api/ai-config':{
          requireConsent(b.consent);
          if(b.clear===true){aiConfig={};aiSavedInCookie=false;return send(200,{message:'内存及 Cookie 授权已清除'},'application/json; charset=utf-8',{'Set-Cookie':'skillhub_ai=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});}
          if(typeof b.baseURL!=='string'||b.baseURL.length>2048||typeof b.model!=='string'||b.model.length>256)fail('INPUT','请检查接口地址和模型名称');
          const baseURL=endpoint(b), model=b.model.trim();
          const sameEndpoint=aiConfig.protocol===b.protocol&&aiConfig.baseURL&&endpoint(aiConfig)===baseURL;
          const finalKey=typeof b.key==='string'&&b.key.trim()?b.key.trim():sameEndpoint?aiConfig.key:'';
          if(!finalKey||finalKey.length>8192)fail('INPUT','请填写有效的 Token，修改接口地址或协议后需要重新填写');
          const next={protocol:b.protocol,baseURL,model,key:finalKey};
          const saveCookie=b.persistCookie!==false;
          const setCookie=saveCookie?`skillhub_ai=${sealAi(next)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`:'skillhub_ai=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
          if(setCookie.length>4096)fail('LIMIT','保存授权所需空间超过浏览器 Cookie 上限，请取消勾选保存授权');
          aiConfig=next;
          aiSavedInCookie=saveCookie;
          return send(200,{message:saveCookie?'授权已启用并加密保存到浏览器 HttpOnly Cookie（30 天有效）':'仅在当前本机进程内存保存，退出后清除'},'application/json; charset=utf-8',{'Set-Cookie':setCookie});
        }
        case '/api/delete-item':{
          const c=await ensureScan();
          const item=c.items.find(i=>i.id===b.id);
          if(!item)fail('ITEM','未找到要删除的条目，请先刷新扫描');
          const result=await store.exclusive(async()=>{
            try{return await deleteItem(item,{home,versions,store,workspaces:settings.workspaces||[],extraRoots:settings.extraRoots||[],consent:b.consent});}
            finally{invalidateCatalog();}
          });
          return send(200,result);
        }
        case '/api/delete-group':{
          if(!Array.isArray(b.ids))fail('INPUT','请先核对要卸载的分组条目');
          const c=await ensureScan();
          const result=await store.exclusive(async()=>{
            try{return await deleteGroup({host:b.host,group:b.group,items:c.items,expectedIds:b.ids,home,versions,store,workspaces:settings.workspaces||[],extraRoots:settings.extraRoots||[],consent:b.consent});}
            finally{invalidateCatalog();}
          });
          return send(200,result);
        }
        case '/api/ai':{
          const c=await ensureScan();
          const rows=pickCandidates(c.items,b.query,{host:b.host||'',installedOnly:b.installedOnly===true});
          const web=aiConfig.key&&b.consent===true&&b.webSearch===true&&b.installedOnly!==true?await searchGithubPlugins(b.query,{installed:c.items,host:b.host}):{items:[],warning:''};
          const result=await analyzeCandidates({query:b.query,candidates:rows.map(r=>r.item),webCandidates:web.items,config:aiConfig,consent:b.consent});
          return send(200,enrichAiResult(result,c.items,rows,web));
        }
        case '/api/ai-stream':{
          const c=await ensureScan();
          const rows=pickCandidates(c.items,b.query,{host:b.host||'',installedOnly:b.installedOnly===true});
          res.writeHead(200,{...headers,'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
          res.flushHeaders?.();
          const emit=(event,data)=>{if(!res.destroyed&&!res.writableEnded)res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
          const ac=new AbortController();
          res.once('close',()=>{if(!res.writableEnded)ac.abort();});
          if(res.destroyed)ac.abort();
          const config=aiConfig;
          const webSearch=!!config.key&&b.consent===true&&b.webSearch===true&&b.installedOnly!==true;
          emit('status',{stage:'accepted',candidates:rows.length,webSearch,configured:!!config.key,model:config.model||'',endpoint:config.baseURL||'',at:Date.now()});
          let web={items:[],warning:''};
          if(webSearch) {
            emit('web_search',{stage:'searching',message:'正在搜索 GitHub 互联网最佳插件/技能仓库…'});
            web=await searchGithubPlugins(b.query,{signal:ac.signal,installed:c.items,host:b.host});
            emit('web_search',{stage:'found',count:web.items.length,duplicates:web.duplicates,warning:web.warning,repos:web.items.map(w=>w.repo)});
          }
          if(ac.signal.aborted)return;
          const result=await analyzeCandidates({query:b.query,candidates:rows.map(r=>r.item),webCandidates:web.items,config,consent:b.consent,signal:ac.signal,onEvent:ev=>emit(ev.type,ev)});
          emit('result',enrichAiResult(result,c.items,rows,web));
          if(!res.writableEnded)res.end();
          return;
        }
        case '/api/install-github':{
          const result=await store.exclusive(async()=>{
            try{return await installGithubPlugin({repo:b.repo,hosts:b.hosts,home,versions,consent:b.consent});}
            finally{invalidateCatalog();}
          });
          return send(200,result);
        }
        case '/api/ai-translate':{const item=(await ensureScan()).items.find(i=>i.id===b.id);if(!item)fail('ITEM','没有此条目');if(b.hash!==undefined&&b.hash!==item.hash)fail('CHANGED','原始说明已变化，请刷新后重试');const result=await translateDescription({id:item.id,description:item.description,hash:item.hash,name:item.name,host:item.host,kind:item.kind,config:aiConfig,consent:b.consent});return send(200,result);}
        case '/api/ai-refine':{const result=await refineQuery({query:b.query,config:aiConfig,consent:b.consent});return send(200,result);}
        case '/api/auto-update-schedule':{
          requireConsent(b.consent);
          if(b.enabled===true&&!validTime(b.time))fail('INPUT','请填写 24 小时制时间，例如 03:30');
          const result=await store.exclusive(async()=>{
            try{return await scheduleOps.set({time:b.time||DEFAULT_TIME,enabled:b.enabled===true,node:process.execPath,script:updateScript});}
            finally{invalidateCatalog();}
          });
          return send(200,{...result,autoUpdate:await autoUpdateState()});
        }
        case '/api/auto-update-run':{
          requireConsent(b.consent);
          const summary=await scheduleOps.run({home,store});
          invalidateCatalog();
          return send(200,{summary,autoUpdate:await autoUpdateState()});
        }
        case '/api/update-preview':{const manifest=await inspectRelease(b.directory);const id=nonce();if(releases.size>=30)releases.clear();releases.set(id,{directory:b.directory,manifest});return send(200,{id,version:manifest.version,files:manifest.files.length,message:'校验值不能代替发布者签名；仅导入可信来源的发布目录'});}
        case '/api/update':{const r=releases.get(b.id);if(!r)fail('PLAN','请重新预览更新');const result=await stageRelease(r.directory,updateRoot||path.join(store.dir,'updates'),b.consent,version,r.manifest);releases.delete(b.id);return send(200,result);}
        default:return send(404,{error:'接口不存在'});
      }
    }catch(e){const code=String(e.code||'INPUT');const exposed=new Set(['CONSENT','PATH','LINK','LIMIT','NAME','CHANGED','BLOCKED','USED','PLAN','VERSION','SCHEMA','SECRET','BUNDLE','OUTPUT','CONNECTOR','CONFLICT','COLLISION','HASH','RELEASE','EXISTS','INPUT','ITEM','HOST','PARSE','BUSY','RESTORE','URL','CONFIG']);if(res.headersSent){if(!res.writableEnded)res.end();return;}return send(code==='LIMIT'?413:400,{error:exposed.has(code)?safeText(e.message,500):'操作失败，请检查输入、目录权限或配置格式；未显示敏感原文',code});}
  });
  server.requestTimeout=180000;server.headersTimeout=10000;
  const app={server,bootstrapToken,url:'',close:()=>new Promise(resolve=>{aiConfig={};server.closeAllConnections();server.close(resolve);})};
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});app.url='http://127.0.0.1:'+server.address().port;return app;
}
function pickCandidates(items,query,{host='',installedOnly=false}={}) {
  const matched=recommend(items,query,{host,installedOnly,limit:25});
  if(matched.length)return matched;
  return items.filter(i=>(!host||i.host===host)&&i.status!=='disabled'&&(!installedOnly||!['reference','unknown'].includes(i.status))&&['skill','command','hook','connector'].includes(i.kind)).slice(0,25).map(item=>({item,score:0,rating:50,reasons:['本机已发现候选']}));
}
function enrichAiResult(result,allItems,rows,web) {
  const local=result.mode==='ai'
    ?result.results.map(r=>({...r,item:publicItem(allItems.find(i=>i.id===r.id))})).sort((a,b)=>(b.score||0)-(a.score||0))
    :rows.filter(r=>r.score>0).slice(0,5).map(r=>({id:r.item.id,score:r.rating,reason:r.reasons.join(' · ')||'本地匹配',item:publicItem(r.item)}));
  const webMap=new Map((web?.items||[]).map(w=>[w.id,w]));
  const starMax=Math.max(0,...(web?.items||[]).map(w=>Number(w.stars)||0));
  const popularity=w=>starMax>0?Math.round(Math.log10((Number(w.stars)||0)+1)/Math.log10(starMax+1)*100):0;
  const openSource=w=>w.license&&w.license!=='unknown'&&w.license!=='NOASSERTION'?100:0;
  const recency=w=>{const time=Date.parse(w.updatedAt||'');if(!Number.isFinite(time))return 0;const days=Math.max(0,(Date.now()-time)/86400000);return Math.round(100*Math.exp(-days/730));};
  const combined=(relevance,w)=>Math.max(1,Math.min(100,Math.round((Number(relevance)||0)*.47+popularity(w)*.35+openSource(w)*.14+recency(w)*.04)));
  let webResults=[];
  if(result.mode==='ai'&&Array.isArray(result.webResults)&&result.webResults.length) {
    webResults=result.webResults.map(w=>{const repo=webMap.get(w.id);if(!repo)return null;return {...repo,relevanceScore:w.score,popularityScore:popularity(repo),score:combined(w.score,repo),reason:w.reason,targets:w.targets};}).filter(Boolean).sort((a,b)=>(b.score||0)-(a.score||0)||(b.stars||0)-(a.stars||0));
  } else if(web?.items?.length) {
    webResults=web.items.slice(0,5).map((w,idx)=>{const relevance=Math.max(55,82-idx*5);return {...w,relevanceScore:relevance,popularityScore:popularity(w),score:combined(relevance,w),reason:'GitHub 热门候选 · ★ '+Number(w.stars||0).toLocaleString()+' · 综合需求相关度、热度与许可证',targets:['claude','codex','agy']};}).sort((a,b)=>(b.score||0)-(a.score||0)||(b.stars||0)-(a.stars||0));
  }
  return {...result,results:local,webResults,webWarning:web?.warning||'',webDuplicates:web?.duplicates||0};
}
function selectedWorkspace(p,settings){if(!p)return null;if(!settings.workspaces?.includes(p))fail('PATH','工作区未列入扫描范围');return p;}
export function planView(plan){return {id:plan.id,host:plan.host,workspace:plan.workspace,operations:plan.operations.map(({target,hash,expectedHash,fields})=>({target,hash,action:expectedHash===null?'新建':'备份后修改',fields})),conflicts:plan.conflicts,blocked:plan.blocked,pending:plan.pending};}
