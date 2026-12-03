import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSeed } from '../scripts/build-seed.mjs';
import { packageRelease } from '../scripts/package.mjs';
import { inspectRelease } from '../src/updater.mjs';
import { scanCatalog } from '../src/catalog.mjs';
import { connectorPlan, applyPlan, planMigration, exportBundle, validateBundle } from '../src/migration.mjs';
import { Store } from '../src/store.mjs';
import { sha256 } from '../src/security.mjs';
async function tmp(t){const p=await fs.mkdtemp(path.join(os.tmpdir(),'skillhub-release-'));t.after(()=>fs.rm(p,{force:true,recursive:true}));return p;}
const versions={claude:'2.1.335',codex:'0.173.0',agy:'1.5.12'};
test('seed: only approved licenses, no absolute user paths, do not claim installed',async t=>{
  const out=await tmp(t);const inventory={rows:[{host:'claude',group:'ecc',name:'test',description:'Testing',zh:'测试',invocation:'/ecc:test',path:'C:/private/source'},{host:'claude',group:'project',name:'private',description:'private',zh:'内部'}]};
  const rows=await buildSeed(inventory,out,{ecc:{license:'MIT',text:'MIT License\nPermission is hereby granted, free of charge',source:'https://github.com/affaan-m/ECC'}});
  assert.equal(rows.length,1);assert.ok(!JSON.stringify(rows).includes('C:/private'));assert.equal(rows[0].status,'reference');assert.equal(rows[0].transferable,false);
});
test('package: complete hashes, no local data, refuses overwrite',async t=>{
  const source=await tmp(t),dest=path.join(await tmp(t),'release');await fs.mkdir(path.join(source,'src'));await fs.writeFile(path.join(source,'src/main.mjs'),'export {}');await fs.writeFile(path.join(source,'package.json'),'{"version":"1.0.0"}');await fs.writeFile(path.join(source,'.env'),'private');
  await packageRelease(source,dest,{required:false});assert.equal((await inspectRelease(dest)).version,'1.0.0');await assert.rejects(fs.access(path.join(dest,'.env')));await assert.rejects(packageRelease(source,dest,{required:false}));
});
test('package: allows dependency source files named credentials without treating them as user secrets',async t=>{
  const source=await tmp(t),dest=path.join(await tmp(t),'release');await fs.mkdir(path.join(source,'node_modules/pkg/credentials'),{recursive:true});await fs.writeFile(path.join(source,'package.json'),'{"version":"1.0.0"}');await fs.writeFile(path.join(source,'node_modules/pkg/credentials.d.mts'),'export type Credentials = unknown;');await fs.writeFile(path.join(source,'node_modules/pkg/credentials/types.mjs'),'export {};');
  await packageRelease(source,dest,{required:false});assert.equal((await inspectRelease(dest)).version,'1.0.0');
});
test('package: dependency exceptions never permit actual environment files',async t=>{
  const source=await tmp(t),dest=path.join(await tmp(t),'release');await fs.mkdir(path.join(source,'node_modules/pkg/credentials'),{recursive:true});await fs.writeFile(path.join(source,'package.json'),'{"version":"1.0.0"}');await fs.writeFile(path.join(source,'node_modules/pkg/credentials/.env'),'opaque');
  await assert.rejects(packageRelease(source,dest,{required:false}));
});
test('connector: template-based target setup, config backup and safe recovery',async t=>{
  const home=await tmp(t),store=new Store(path.join(home,'private'));await store.init();const target=path.join(home,'.claude.json');const original='// kept\n{"theme":"dark","mcpServers":{}}';await fs.writeFile(target,original);
  const plan=await connectorPlan('claude','docs',{type:'http',url:'https://example.com/mcp'},{home,versions});await applyPlan(plan,true,store);assert.ok((await fs.readFile(target,'utf8')).includes('kept'));const journal=await store.read('journal',[]);await store.restore(journal[0].id);assert.equal(await fs.readFile(target,'utf8'),original);
});
test('migration: blocks active global hooks disguised as resource files',async t=>{
  const home=await tmp(t);const content=Buffer.from('---\nname: wind\ndescription: task\nlicense: MIT\n---\ntask');const bundle={schemaVersion:1,entries:[{id:'x',host:'claude',kind:'skill',name:'wind',license:'MIT',files:[{relative:'SKILL.md',bytes:content.toString('base64'),hash:sha256(content),size:content.length}]}]};
  assert.ok((await planMigration(bundle,'codex',{home,versions:{codex:'999.0.0'}})).blocked.length>0);
  bundle.entries[0].files.push({...bundle.entries[0].files[0],relative:'SKILL.md/child'});assert.throws(()=>validateBundle(bundle));
});
test('catalog: command frontmatter uses filename and host-only resources remain distinct',async t=>{
 const home=await tmp(t),plugin=path.join(home,'plug');await fs.mkdir(path.join(plugin,'commands'),{recursive:true});await fs.writeFile(path.join(plugin,'commands/check.md'),'---\ndescription: 检查文件\n---\nCheck.');await fs.mkdir(path.join(home,'.claude/plugins'),{recursive:true});await fs.writeFile(path.join(home,'.claude/plugins/installed_plugins.json'),JSON.stringify({plugins:{'test@local':[{scope:'user',installPath:plugin,version:'1'}]}}));
 const s=await scanCatalog({home,versions});assert.ok(s.items.some(i=>i.kind==='command'&&i.name==='check'));
});
