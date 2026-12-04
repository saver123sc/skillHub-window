import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { containsSecret, sha256 } from '../src/security.mjs';
import { appendConnector, connectorTemplate } from '../src/adapters.mjs';
import { validateBundle, planMigration, applyPlan, connectorPlan, installGithubPlugin, deleteItem, deleteGroup, exportBundle } from '../src/migration.mjs';
import { scanCatalog } from '../src/catalog.mjs';
import { createApp } from '../src/server.mjs';
import { stageRelease } from '../src/updater.mjs';
import { packageRelease } from '../scripts/package.mjs';
import { Store } from '../src/store.mjs';
import { aiPayload, analyzeCandidates, searchGithubPlugins, translateDescription } from '../src/ai.mjs';
import { recommend } from '../src/recommend.mjs';
const versions={claude:'2.1.335',codex:'0.173.0',agy:'1.5.12'};
async function tmp(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'skillhub-regression-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
async function put(root,relative,text){const file=path.join(root,relative);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);return file;}
function resource(relative,text){const b=Buffer.from(text);return {relative,bytes:b.toString('base64'),size:b.length,hash:sha256(b)};}
function bundle(){return {schemaVersion:1,entries:[{id:'wind',host:'claude',name:'wind',kind:'skill',license:'MIT',files:[resource('SKILL.md','---\nname: wind\ndescription: Wind data\nlicense: MIT\n---\nWind data')]}]};}
test('batch backup preserves valid entries, deduplicates identical sources on import and reports divergent ones',async t=>{
  const home=await tmp(t);
  const clean=await put(home,'.agents/skills/wind/SKILL.md','---\nname: wind\ndescription: Wind data\nlicense: MIT\n---\n');
  const blocked=await put(home,'.claude/skills/demo/SKILL.md','---\nname: demo\ndescription: Example\nlicense: MIT\n---\n');
  await put(path.dirname(blocked),'.env','SAMPLE=fixture');
  const scan=await scanCatalog({home,versions});
  const ids=scan.items.filter(item=>item.path===clean||item.path===blocked).map(item=>item.id);
  await assert.rejects(exportBundle(scan.items,ids,true),{code:'SECRET'});
  const {bundle:result,skipped}=await exportBundle(scan.items,ids,true,{skipUnavailable:true});
  assert.equal(result.entries.length,2);
  assert.equal(skipped.length,1);
  assert.equal(skipped[0].name,'demo');
  const same=await planMigration(result,'claude',{home,versions});
  assert.equal(same.operations.length,1);
  assert.equal(same.conflicts.length,0);
  result.entries[1].files=[resource('SKILL.md','---\nname: wind\ndescription: Other explanation\n---\n')];
  const divergent=await planMigration(result,'claude',{home,versions});
  assert.equal(divergent.conflicts.length,1);
});
async function release(t,version='1.1.0'){const root=await tmp(t);const b=Buffer.from('export {}');await put(root,'src/main.mjs',b);const manifest={schemaVersion:1,version,dataVersion:1,files:[{relative:'src/main.mjs',size:b.length,hash:sha256(b)}]};await put(root,'release.json',JSON.stringify(manifest));return {root,manifest};}
test('security: JSON quoted and short credentials cannot escape the content filter',()=>{
  for(const value of ['{"api_key":"short-secret"}',JSON.stringify({['pass'+'word']:'short'}),'--token=abc123','https://user:short@example.com/mcp'])assert.equal(containsSecret(value),true,value);
  assert.equal(containsSecret('API_KEY=${MY_API_KEY}'),false);
});
test('migration: sensitive credential files are blocked even with opaque contents',()=>{
  for(const name of ['auth.json','credentials.json','cookies.txt','certificate.pfx','secrets/session.bin']){const b=bundle();b.entries[0].files.push(resource(name,'opaque'));assert.throws(()=>validateBundle(b),undefined,name);}
});
test('connector: invalid transport, credential args and remote HTTP never produce writable config',()=>{
  for(const definition of [{url:'http://example.com/mcp'},{url:'file:///C:/secret'},{url:'https://user:short@example.com/mcp'},{url:'https://example.com/mcp?token=x'},{command:'node',args:['--token','short']},{command:'node',args:'bad'},{command:'node',url:'https://example.com'},{command:42}])assert.throws(()=>appendConnector('claude','{}','test',definition));
  assert.throws(()=>connectorTemplate({url:'file:///private'}));
  assert.equal(JSON.parse(appendConnector('claude','{}','test',{url:'https://example.com/mcp'})).mcpServers.test.type,'http');
});
test('catalog: reference translations survive refresh and same-name source identities remain distinct',async t=>{
  const home=await tmp(t),seed=[{id:'one',host:'claude',name:'same',description:'First',invocation:'/a:same'},{id:'two',host:'claude',name:'same',description:'Second',invocation:'/b:same'}];
  let scan=await scanCatalog({home,seed,versions});assert.equal(scan.items.length,2);assert.equal(new Set(scan.items.map(i=>i.id)).size,2);assert.ok(scan.items[0].hash);
  const item=scan.items[0];scan=await scanCatalog({home,seed,versions,translations:{[item.id]:{hash:item.hash,text:'独立中文说明'}}});assert.equal(scan.items.find(i=>i.id===item.id).zh,'独立中文说明');
});
test('migration: project Antigravity writes to a directory that its scanner reads',async t=>{
  const home=await tmp(t),workspace=await tmp(t),store=new Store(path.join(home,'private'));await store.init();
  const plan=await planMigration(bundle(),'agy',{home,workspace,versions});assert.equal((await applyPlan(plan,true,store)).errors.length,0);
  const scan=await scanCatalog({home,workspaces:[workspace],versions});assert.ok(scan.items.some(i=>i.name==='wind'&&i.host==='agy'&&i.scope==='project'));
});
test('migration: host-specific references cannot bypass cross-client compatibility checks',async t=>{
  const b=bundle();b.entries[0].files.push(resource('references/runner.md','Use ${CLAUDE_PLUGIN_ROOT}/scripts/run'));
  assert.ok((await planMigration(b,'codex',{home:await tmp(t),versions})).blocked.length>0);
});
test('store: interrupted journal after completed write can still be safely restored',async t=>{
  const home=await tmp(t),store=new Store(path.join(home,'private'));await store.init();const file=path.join(home,'target');await fs.writeFile(file,'old');
  const entry=await store.recordWrite(file,Buffer.from('new'),sha256(Buffer.from('old')),home);const journal=await store.read('journal',[]);journal[0].state='prepared';await store.write('journal',journal);
  await store.restore(entry.id);assert.equal(await fs.readFile(file,'utf8'),'old');
});
test('store: failed new-file write never exposes a partially written target',async t=>{
  const home=await tmp(t),store=new Store(path.join(home,'private'));await store.init();const dir=path.join(home,'target');await fs.mkdir(dir);const file=path.join(dir,'SKILL.md');const write=fs.writeFile.bind(fs);
  t.mock.method(fs,'writeFile',async(name,bytes,options)=>{if(path.dirname(String(name))===dir){await write(name,'partial',options);throw Object.assign(new Error('simulated disk full'),{code:'ENOSPC'});}return write(name,bytes,options);});
  await assert.rejects(store.recordWrite(file,Buffer.from('complete resource'),null,home));await assert.rejects(fs.access(file));assert.deepEqual(await fs.readdir(dir),[]);
});
test('package: refuses nested secret files and never leaves a partial release',async t=>{
  const source=await tmp(t),destination=path.join(await tmp(t),'release');await put(source,'package.json','{"version":"1.0.0"}');await put(source,'src/.env','opaque');
  await assert.rejects(packageRelease(source,destination,{required:false}));await assert.rejects(fs.access(destination));
});
test('update: release changed since preview cannot be activated',async t=>{
  const {root,manifest}=await release(t),dest=await tmp(t);const bytes=Buffer.from('export const changed=true');await put(root,'src/main.mjs',bytes);await put(root,'release.json',JSON.stringify({...manifest,files:[{relative:'src/main.mjs',size:bytes.length,hash:sha256(bytes)}]}));
  await assert.rejects(stageRelease(root,dest,true,'1.0.0',manifest));await assert.rejects(fs.access(path.join(dest,'active.json')));
});
test('ai: candidate names and UNC paths are scrubbed before leaving the machine',()=>{
  const payload=aiPayload('Read \\\\server\\private\\file.txt',[{id:'one',name:'sk-'+'example0123456789abcdef',description:'useful'}]);
  assert.ok(!JSON.stringify(payload).includes('example0123456789abcdef'));assert.ok(!payload.query.includes('private'));
});
test('connector: unsupported and credential-bearing template fields are rejected on import',()=>{
  for(const definition of [{command:'node',args:['opaque-secret']},{url:'https://example.com',headers:{Authorization:'opaque'}},{command:'node',extra:'opaque'}]){
    const b={schemaVersion:1,entries:[{id:'c',name:'c',host:'claude',kind:'connector',template:{definition,needsSetup:[]}}]};assert.throws(()=>validateBundle(b));
  }
});
test('server: installed application version controls upgrade comparisons',async t=>{
  const home=await tmp(t),root=await tmp(t),store=new Store(path.join(home,'private'));await store.init();await put(root,'package.json','{"version":"1.2.0"}');
  const app=await createApp({home,root,store,versions,seed:[]});t.after(()=>app.close());
  const boot=await fetch(app.url+'/bootstrap',{method:'POST',body:new URLSearchParams({token:app.bootstrapToken}),redirect:'manual'});const cookie=boot.headers.get('set-cookie').split(';')[0];
  const state=await (await fetch(app.url+'/api/state',{headers:{cookie}})).json();assert.equal(state.version,'1.2.0');
  const {root:releaseDir}=await release(t);const post=(route,body)=>fetch(app.url+'/api/'+route,{method:'POST',headers:{cookie,Origin:app.url,'Content-Type':'application/json','X-CSRF-Token':state.csrf},body:JSON.stringify(body)});
  const preview=await (await post('update-preview',{directory:releaseDir})).json();assert.equal((await post('update',{id:preview.id,consent:true})).status,400);
});
test('catalog: supports local codex 0.172.0 and agy 1.5.17, root plugin skills and root plugin.json',async t=>{
  const home=await tmp(t),plugin=path.join(home,'.claude/plugins/cache/hallmark/hallmark/2.0.0');
  await put(plugin,'hallmark/SKILL.md','---\nname: hallmark\ndescription: Visual design skill\n---\n');
  await put(home,'.claude/plugins/installed_plugins.json',JSON.stringify({plugins:{'hallmark@hallmark':[{installPath:plugin,version:'2.0.0',scope:'user'}]}}));
  await put(home,'.gemini/config/plugins/demo/plugin.json',JSON.stringify({name:'demo',version:'2.0.0'}));
  await put(home,'.gemini/config/plugins/demo/skills/demo/SKILL.md','---\nname: demo\ndescription: Demo skill\n---\n');
  const scan=await scanCatalog({home,versions:{claude:'2.1.335',codex:'0.172.0',agy:'1.5.17'}});
  assert.equal(scan.clients.every(c=>c.writable),true);
  assert.ok(scan.items.some(i=>i.host==='claude'&&i.name==='hallmark'&&i.kind==='skill'));
  assert.ok(scan.items.some(i=>i.host==='agy'&&i.name==='demo'&&i.kind==='plugin'&&i.version==='2.0.0'));
});
test('catalog & sse: discovers hooks, sanitizes MCP preview and streams real SSE tokens',async t=>{
  const http=await import('node:http');
  const home=await tmp(t),root=await tmp(t),store=new Store(path.join(home,'private'));await store.init();
  await put(root,'package.json','{"version":"1.0.1"}');
  const plugin=path.join(home,'.claude/plugins/cache/ecc/ecc/2.2.3');
  await put(plugin,'skills/vue-review/SKILL.md','---\nname: vue-review\ndescription: Vue 代码审查技能\n---\n');
  await put(plugin,'hooks/hooks.json',JSON.stringify({hooks:{PreToolUse:[{matcher:'Bash',hooks:[{type:'command',command:'echo ok'}]}]}}));
  await put(home,'.claude/plugins/installed_plugins.json',JSON.stringify({plugins:{'ecc@ecc':[{installPath:plugin,version:'2.2.3',scope:'user'}]}}));
  await put(home,'.claude.json',JSON.stringify({mcpServers:{demo:{command:'node',args:['secret-arg'],env:{API_KEY:'top-secret'}}}}));
  const scan=await scanCatalog({home,versions});
  assert.ok(scan.items.some(i=>i.kind==='hook'&&i.hookEvent==='PreToolUse'&&i.host==='claude'));
  const mcp=scan.items.find(i=>i.kind==='connector'&&i.name==='demo');
  assert.ok(mcp?.connectorPreview&&!JSON.stringify(mcp.connectorPreview).includes('top-secret'));
  const mockLlm=http.createServer((req,res)=>{
    let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
      const body=JSON.parse(raw);const userPayload=JSON.parse(body.messages[1].content);const id=userPayload.candidates[0].id;
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      const full=JSON.stringify({results:[{id,reason:'适合当前 Vue 审查任务'}]});
      for(const part of [full.slice(0,20),full.slice(20)])res.write(`data: ${JSON.stringify({choices:[{delta:{content:part}}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(r=>mockLlm.listen(0,'127.0.0.1',r));t.after(()=>mockLlm.close());
  const llmUrl=`http://127.0.0.1:${mockLlm.address().port}/v1`;
  const app=await createApp({home,root,store,versions,seed:[]});t.after(()=>app.close());
  const boot=await fetch(app.url+'/bootstrap',{method:'POST',body:new URLSearchParams({token:app.bootstrapToken}),redirect:'manual'});const cookie=boot.headers.get('set-cookie').split(';')[0];
  const state=await (await fetch(app.url+'/api/state',{headers:{cookie}})).json();
  const post=(route,body)=>fetch(app.url+'/api/'+route,{method:'POST',headers:{cookie,Origin:app.url,'Content-Type':'application/json','X-CSRF-Token':state.csrf},body:JSON.stringify(body)});
  assert.equal((await post('ai-config',{protocol:'openai',baseURL:llmUrl,model:'mock-model',key:'local-test-key',consent:true})).status,200);
  const query='Vue 代码审查';
  const invalid=await post('ai-config',{protocol:'openai',baseURL:'http://example.com/v1',model:'mock-model',key:'local-test-key',consent:true});
  assert.equal((await invalid.json()).code,'URL');
  const unrelated=await post('ai-config',{protocol:'openai',baseURL:'https://example.com/v1',model:'mock-model',key:'',consent:true});
  assert.equal((await unrelated.json()).code,'INPUT');
  const oversized=await post('ai-config',{protocol:'openai',baseURL:llmUrl,model:'mock-model',key:'x'.repeat(4096),persistCookie:true,consent:true});
  assert.equal(oversized.status,413);
  const fallback=await post('ai-stream',{query:'zzznomatchzzz',webSearch:true,consent:false});
  const fallbackText=await fallback.text();
  assert.ok(!fallbackText.includes('event: web_search'));
  assert.match(fallbackText,/"results":\[\]/u);
  const sseResp=await post('ai-stream',{query,consent:true});
  assert.equal(sseResp.status,200);assert.match(sseResp.headers.get('content-type'),/text\/event-stream/);
  const text=await sseResp.text();
  assert.match(text,/event: status/);assert.match(text,/event: sending/);assert.match(text,/event: first_token/);assert.match(text,/event: token/);assert.match(text,/event: result/);
  assert.ok(text.includes('适合当前 Vue 审查任务'));
});
test('ranking, web candidates & github installer: scores sorted desc, rejects forged web IDs and installs to all 3 editors',async t=>{
  const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');const exec=promisify(execFile);
  const items=[{id:'a',host:'claude',name:'vue-refactor',zh:'Vue 页面重构',description:'vue',status:'discovered'},{id:'b',host:'claude',name:'notes',zh:'包含 vue 关键字的普通文档',description:'',status:'discovered'}];
  const off=recommend(items,'vue-refactor');assert.equal(off[0].item.id,'a');assert.ok(off[0].rating>off[1].rating&&off[0].rating<=99);
  const webCandidates=[{id:'web:demo/skill-pack',repo:'demo/skill-pack',name:'skill-pack',stars:500,license:'MIT',description:'Demo skill'}];
  const config={protocol:'openai',baseURL:'https://example.com/v1',model:'m',key:'k'};
  const ranked=await analyzeCandidates({query:'vue',candidates:items,webCandidates,config,consent:true},async()=>({results:[{id:'b',score:70,reason:'次选'},{id:'a',score:96,reason:'首选'}],webResults:[{id:'web:demo/skill-pack',score:91,reason:'开源最佳',targets:['claude','codex']}]}));
  assert.equal(ranked.mode,'ai');assert.deepEqual(ranked.results.map(r=>r.id),['a','b']);assert.equal(ranked.webResults[0].score,91);
  const forged=await analyzeCandidates({query:'vue',candidates:items,webCandidates,config,consent:true},async()=>({results:[],webResults:[{id:'web:evil/forged',score:99,reason:'fake'}]}));
  assert.equal(forged.mode,'offline');
  await assert.rejects(installGithubPlugin({repo:'../bad',hosts:['claude'],home:await tmp(t),versions,consent:true}));
  const repoDir=await tmp(t),home=await tmp(t);
  await put(repoDir,'skills/demo-skill/SKILL.md','---\nname: demo-skill\ndescription: 演示技能\n---\nBody');
  await put(repoDir,'LICENSE','MIT License');
  await exec('git',['init'],{cwd:repoDir});await exec('git',['config','user.email','t@example.com'],{cwd:repoDir});await exec('git',['config','user.name','t'],{cwd:repoDir});
  await exec('git',['add','.'],{cwd:repoDir});await exec('git',['commit','-m','init'],{cwd:repoDir});
  const res=await installGithubPlugin({repo:'demo/skill-pack',hosts:['claude','codex','agy'],home,versions,consent:true,cloneSource:repoDir});
  assert.equal(res.results.length,3);assert.ok(res.results.every(r=>r.status==='installed'&&r.installed===1));
  assert.ok(await fs.readFile(path.join(home,'.claude/skills/demo-skill/SKILL.md'),'utf8'));
  assert.ok(await fs.readFile(path.join(home,'.codex/skills/demo-skill/SKILL.md'),'utf8'));
  assert.ok(await fs.readFile(path.join(home,'.gemini/config/plugins/skill-pack/skills/demo-skill/SKILL.md'),'utf8'));
  const scan=await scanCatalog({home,versions});
  for(const host of ['claude','codex','agy']){
    assert.ok(scan.items.some(item=>item.host===host&&item.repository==='demo/skill-pack'));
  }
});
test('github search filters installed repositories before ranking, with client scope and distinct same-name repos',async t=>{
  const home=await tmp(t);
  const plugin=path.join(home,'.claude/plugins/cache/review/market/1.0');
  await put(plugin,'skills/review/SKILL.md','---\nname: review\ndescription: Code review\n---\n');
  await put(home,'.claude/plugins/installed_plugins.json',JSON.stringify({plugins:{'review@market':[{installPath:plugin}]}}));
  await put(home,'.claude/plugins/known_marketplaces.json',JSON.stringify({market:{source:{source:'github',repo:'Original/Review'}}}));
  await put(home,'.codex/skills/legacy/SKILL.md','---\nname: legacy\ndescription: Review Vue components\n---\n');
  const {items}=await scanCatalog({home,versions,seed:[{id:'reference',host:'codex',name:'reference',repository:'docs/reference'}]});
  const repo=(full_name,description,stargazers_count)=>({
    full_name,html_url:`https://github.com/${full_name}`,description,stargazers_count,license:{spdx_id:'MIT'}
  });
  const github=[
    repo('ORIGINAL/review','Primary plugin',1000),
    repo('original/Review','Primary plugin',999),
    repo('fork/review','Independent plugin',200),
    repo('legacy/legacy','Review Vue components',100),
    repo('docs/reference','Only an index locally',1)
  ];
  const fetchImpl=async()=>Response.json({items:github});
  const any=await searchGithubPlugins('Vue',{installed:items,fetchImpl});
  assert.equal(any.duplicates,2);
  assert.deepEqual(any.items.map(item=>item.repo),['fork/review','docs/reference']);
  const codex=await searchGithubPlugins('Vue',{installed:items,host:'codex',fetchImpl});
  assert.equal(codex.duplicates,1);
  assert.deepEqual(codex.items.map(item=>item.repo),['ORIGINAL/review','fork/review','docs/reference']);
});
test('translation supplies skill context and rejects altered inline commands',async()=>{
  const description='Use `review --dry-run` only when checking Vue components.';
  const req={id:'review',hash:'source',name:'vue-review',host:'codex',kind:'skill',description,
    config:{protocol:'openai',baseURL:'http://127.0.0.1:8080',model:'mock',key:'test'},consent:true};
  const result=await translateDescription(req,async payload=>{
    assert.deepEqual(payload,{name:'vue-review',host:'codex',kind:'skill',description});
    return {translation:'仅在检查 Vue 组件时使用 `review --dry-run`。'};
  });
  assert.equal(result.translation,'仅在检查 Vue 组件时使用 `review --dry-run`。');
  await assert.rejects(translateDescription(req,async()=>({translation:'检查 Vue 组件时运行审查。'})),{code:'OUTPUT'});
});
test('delete & cookie: physically deletes suites/items/hooks/mcp and persists AI token in encrypted HttpOnly cookie across restarts',async t=>{
  const home=await tmp(t),root=await tmp(t),store=new Store(path.join(home,'private'));await store.init();
  await put(root,'package.json','{"version":"1.0.1"}');
  const eccPlugin=path.join(home,'.claude/plugins/cache/ecc/ecc/2.2.3');
  await put(eccPlugin,'skills/tdd/SKILL.md','---\nname: tdd\ndescription: TDD\n---\n');
  await put(eccPlugin,'hooks/hooks.json',JSON.stringify({hooks:{PreToolUse:[{matcher:'Bash',hooks:[]}]}}));
  await put(home,'.claude/plugins/installed_plugins.json',JSON.stringify({plugins:{'ecc@ecc':[{installPath:eccPlugin,version:'2.2.3',scope:'user'}]}}));
  await put(home,'.claude/settings.json',JSON.stringify({enabledPlugins:{'ecc@ecc':true}}));
  await put(home,'.codex/skills/my-skill/SKILL.md','---\nname: my-skill\ndescription: 个人技能\n---\n');
  await put(home,'.codex/config.toml','[mcp_servers.demo]\ncommand = "node"\nargs = []\n\n[plugins."ponytail@ponytail"]\nenabled = true\n');
  await put(home,'.codex/plugins/cache/ponytail/ponytail/5.3.3/skills/ponytail/SKILL.md','---\nname: ponytail\ndescription: Ponytail\n---\n');
  await put(home,'.gemini/config/plugins/ponytail/plugin.json','{"name":"ponytail","version":"5.3.3"}');
  await put(home,'.gemini/config/plugins/ponytail/skills/ponytail/SKILL.md','---\nname: ponytail\ndescription: Ponytail\n---\n');
  let scan=await scanCatalog({home,versions});
  const ecc=scan.items.filter(i=>i.host==='claude'&&i.source==='ecc@ecc');
  await assert.rejects(deleteGroup({host:'claude',group:'ecc',items:scan.items,expectedIds:[ecc[0].id],home,versions,store,consent:true,useCli:false}),{code:'CHANGED'});
  await fs.access(eccPlugin);
  // 1. Delete entire ecc suite on Claude
  const eccDel=await deleteGroup({host:'claude',group:'ecc',items:scan.items,home,versions,store,consent:true,useCli:false});
  assert.equal(eccDel.errors.length,0);
  await assert.rejects(fs.access(eccPlugin));
  // 2. Delete single Codex user skill + Codex MCP connector + Codex ponytail suite
  const codexSkill=scan.items.find(i=>i.host==='codex'&&i.name==='my-skill');
  await deleteItem(codexSkill,{home,versions,store,consent:true,useCli:false});
  await assert.rejects(fs.access(path.join(home,'.codex/skills/my-skill')));
  const codexMcp=scan.items.find(i=>i.host==='codex'&&i.kind==='connector'&&i.name==='demo');
  await deleteItem(codexMcp,{home,versions,store,consent:true,useCli:false});
  assert.ok(!(await fs.readFile(path.join(home,'.codex/config.toml'),'utf8')).includes('[mcp_servers.demo]'));
  const agyDel=await deleteGroup({host:'agy',group:'ponytail',items:scan.items,home,versions,store,consent:true,useCli:false});
  assert.equal(agyDel.errors.length,0);
  await assert.rejects(fs.access(path.join(home,'.gemini/config/plugins/ponytail')));
  // 3. Encrypted HttpOnly AI Cookie persists across server restart
  const app1=await createApp({home,root,store,versions,seed:[]});t.after(()=>app1.close());
  const b1=await fetch(app1.url+'/bootstrap',{method:'POST',body:new URLSearchParams({token:app1.bootstrapToken}),redirect:'manual'});const c1=b1.headers.get('set-cookie').split(';')[0];
  const s1=await (await fetch(app1.url+'/api/state',{headers:{cookie:c1}})).json();
  const saveResp=await fetch(app1.url+'/api/ai-config',{method:'POST',headers:{cookie:c1,Origin:app1.url,'Content-Type':'application/json','X-CSRF-Token':s1.csrf},body:JSON.stringify({protocol:'openai',baseURL:'https://example.com/v1',model:'gpt-test',key:'super-secret-token',persistCookie:true,consent:true})});
  assert.equal(saveResp.status,200);
  const aiSetCookie=saveResp.headers.get('set-cookie');
  assert.ok(aiSetCookie.includes('HttpOnly')&&aiSetCookie.includes('SameSite=Strict')&&!aiSetCookie.includes('super-secret-token'));
  const aiCookiePair=aiSetCookie.split(';')[0];
  await app1.close();
  // Restart a brand-new server instance on a new port sharing the same store
  const app2=await createApp({home,root,store,versions,seed:[]});t.after(()=>app2.close());
  const b2=await fetch(app2.url+'/bootstrap',{method:'POST',body:new URLSearchParams({token:app2.bootstrapToken}),redirect:'manual'});const c2=b2.headers.get('set-cookie').split(';')[0];
  const s2=await (await fetch(app2.url+'/api/state',{headers:{cookie:`${c2}; ${aiCookiePair}`}})).json();
  assert.equal(s2.ai.configured,true);assert.equal(s2.ai.model,'gpt-test');assert.equal(s2.ai.savedInCookie,true);assert.equal(s2.ai.key,undefined);
});




