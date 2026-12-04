import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as yaml } from 'yaml';
import { appendConnector, connectorTemplate, removeConnector, removeTomlTable } from './adapters.mjs';
import { parse as parseJsonc, modify, applyEdits } from 'jsonc-parser';
export { connectorTemplate } from './adapters.mjs';
import { SKILL_REPOSITORY_FILE, SUPPORTED } from './catalog.mjs';
import { atomicWrite } from './store.mjs';
import { assertInside, containsSecret, exists, fail, LIMITS, plain, readBounded, safeRelative, sensitiveResource, sha256, requireConsent, safeText, walkFiles } from './security.mjs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
const exec=promisify(execFile);
const REPO_RE=/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
export async function exportBundle(items, ids, consent=false, {skipUnavailable=false}={}) {
  requireConsent(consent);if(!Array.isArray(ids)||new Set(ids).size!==ids.length||ids.length>1000)fail('ITEM','选择数量或格式无效');
  const selected=items.filter(item=>ids.includes(item.id));if(selected.length!==ids.length)fail('ITEM','未找到全部条目');
  const entries=[],skipped=[];let total=0,count=0;
  for(const item of selected) {
    try {
      const entry=await exportEntry(item);
      if(skipUnavailable)validateBundle({schemaVersion:1,entries:[entry]});
      const bytes=entry.files.reduce((sum,file)=>sum+file.size,0);
      if(total+bytes>LIMITS.maxTotal||count+entry.files.length>LIMITS.maxFiles)fail('LIMIT','本次备份已达到资源上限，请单独导出此项');
      total+=bytes;count+=entry.files.length;
      entries.push(entry);
    }catch(error){
      if(!skipUnavailable)throw error;
      const expected=['SECRET','LIMIT','LINK','PATH','NAME','COLLISION','BUNDLE','BLOCKED'];
      skipped.push({id:item.id,name:item.name,host:item.host,reason:expected.includes(error.code)?error.message:'资源已变化或无法读取，请重新扫描后单独检查'});
    }
  }
  const bundle={schemaVersion:1,createdAt:new Date().toISOString(),entries};
  if(skipUnavailable)return {bundle,skipped};
  validateBundle(bundle);return bundle;
}
async function exportEntry(item){
  if(!item.transferable||item.status==='disabled')fail('BLOCKED','该条目无法迁移，请核对许可、状态或连接器传输方式');
  const identity={id:item.id,host:item.host,name:item.name,kind:item.kind};
  safeName(item.name);
  if(item.kind==='connector')return {...identity,template:connectorTemplate(item.definition),files:[],license:'configuration'};
  if(item.kind!=='skill')fail('BLOCKED','该类型不支持资源导出');
  const resources=await walkFiles(path.dirname(item.path));
  if(resources.some(f=>sensitiveResource(f.relative)||containsSecret(f.bytes)))fail('SECRET','技能资源可能含凭证，不能自动导出');
  const files=resources.map(f=>({relative:f.relative,bytes:f.bytes.toString('base64'),hash:sha256(f.bytes),size:f.bytes.length}));
  if(item.licenseFile&&!files.some(f=>/^licen[cs]e/i.test(f.relative))) {
    const bytes=await readBounded(item.licenseFile);
    files.push({relative:'LICENSE',bytes:bytes.toString('base64'),hash:sha256(bytes),size:bytes.length});
  }
  return {...identity,license:item.license,files};
}
function safeName(name) {if(typeof name!=='string'||!/^[\p{L}\p{N}_.-]{1,96}$/u.test(name)||name.includes('/')||name.includes('\\'))fail('NAME','名称不合法');safeRelative(name);}
export function validateBundle(bundle) {
  if(!plain(bundle)||bundle.schemaVersion!==1||!Array.isArray(bundle.entries)||bundle.entries.length>1000)fail('BUNDLE','迁移包格式不支持');
  const ids=new Set();let total=0,count=0;
  for(const e of bundle.entries) {
    if(!plain(e)||typeof e.id!=='string'||ids.has(e.id)||!SUPPORTED[e.host])fail('BUNDLE','迁移身份重复或客户端无效');ids.add(e.id);safeName(e.name);
    if(e.kind==='connector') {
      if(!plain(e.template)||!plain(e.template.definition)||containsSecret(JSON.stringify(e.template))||Object.keys(e.template).some(k=>!['definition','needsSetup'].includes(k))||!Array.isArray(e.template.needsSetup)||e.template.needsSetup.some(x=>typeof x!=='string'||x.length>256))fail('BUNDLE','连接器模板无效');
      const clean=connectorTemplate(e.template.definition);
      if(!isDeepStrictEqual(clean.definition,e.template.definition))fail('BUNDLE','只允许已脱敏的连接器模板');
      continue;
    }
    if(e.kind!=='skill'||!['MIT','Apache-2.0','ISC','BSD-3-Clause'].includes(e.license)||!Array.isArray(e.files)||!e.files.some(f=>f.relative==='SKILL.md'))fail('BUNDLE','迁移条目或许可不可用');
    const paths=new Set();
    for(const f of e.files) {
      if(!plain(f)||typeof f.bytes!=='string'||f.bytes.length>Math.ceil(LIMITS.maxFile/3)*4)fail('LIMIT','资源超限');
      const relative=safeRelative(f.relative),key=relative.normalize('NFC').toLowerCase();
      if(paths.has(key)||[...paths].some(p=>p.startsWith(key+'/')||key.startsWith(p+'/')))fail('COLLISION','迁移包存在文件与目录路径冲突');paths.add(key);count++;
      const bytes=Buffer.from(f.bytes,'base64');
      if(bytes.toString('base64')!==f.bytes||bytes.length!==f.size||bytes.length>LIMITS.maxFile||sha256(bytes)!==f.hash||containsSecret(bytes)||sensitiveResource(relative))fail('BUNDLE','资源校验或敏感信息检查失败');
      total+=bytes.length;
      if(total>LIMITS.maxTotal||count>LIMITS.maxFiles)fail('LIMIT','迁移包资源过大');
    }
  }
  return true;
}
export async function planMigration(bundle, host, {home,versions={},workspace=null}={}) {
  validateBundle(bundle);if(!SUPPORTED[host])fail('HOST','目标客户端不支持');
  const root=path.join(workspace||home,host==='claude'?'.claude/skills':host==='codex'||workspace?'.agents/skills':'.gemini/config/skills');
  const plan={id:randomUUID(),host,workspace,operations:[],conflicts:[],blocked:[],pending:[],used:false};
  const sources=new Map();
  if(!SUPPORTED[host].includes(versions[host]))plan.blocked.push({message:'目标版本未验证，禁止写入',code:'UNKNOWN_VERSION'});
  for(const entry of bundle.entries) {
    if(entry.kind==='connector') {plan.pending.push({name:entry.name,template:entry.template,message:'请在目标机器重新填写或使用客户端原生授权'});continue;}
    const skillFile=entry.files.find(f=>f.relative==='SKILL.md');const text=Buffer.from(skillFile.bytes,'base64').toString('utf8');
    const match=text.match(/^---\r?\n([\s\S]*?)\r?\n---/);const meta=match?yaml(match[1],{maxAliasCount:10}):null;
    if(!plain(meta)||meta.name!==entry.name)fail('BUNDLE','技能名称与资源不一致');
    if(entry.host!==host&&entry.files.some(f=>/(?:CLAUDE_(?:PLUGIN_ROOT|SKILL_DIR|PROJECT_DIR)|\$ARGUMENTS|Skill tool|functions\.Agent|allowed-tools|hooks\/)/u.test(Buffer.from(f.bytes,'base64').toString('utf8')))) {plan.blocked.push({name:entry.name,message:'包含宿主专用指令，需要人工适配'});continue;}
    const nameKey=entry.name.normalize('NFC').toLowerCase();
    const original=sources.get(nameKey);
    if(original){
      const files=new Map(original.files.map(f=>[f.relative,f.hash]));
      if(entry.name!==original.name||files.size!==entry.files.length||entry.files.some(f=>files.get(f.relative)!==f.hash)){
        plan.conflicts.push({target:path.join(root,entry.name),reason:'迁移包包含同名异内容技能，请在来源清单中选择一个版本后重新导出'});
      }
      continue;
    }
    sources.set(nameKey,entry);
    for(const f of entry.files) {
      const target=path.join(root,entry.name,...f.relative.split('/'));await assertInside(root,target);
      const before=await exists(target)?await readBounded(target):null;const bytes=Buffer.from(f.bytes,'base64');
      if(before&&sha256(before)!==f.hash)plan.conflicts.push({target,reason:'已有内容不同，默认保留'});
      else if(!before)plan.operations.push({target,root,bytes,expectedHash:null,hash:f.hash});
    }
  }
  return plan;
}
export async function applyPlan(plan, confirmation, store) {
  requireConsent(confirmation);if(plan.used)fail('USED','计划已经应用，请重新扫描');
  if(plan.blocked.length||plan.conflicts.length)fail('BLOCKED','请先解决未支持项或冲突');
  return store.exclusive(async()=>{
    const applied=[],errors=[];plan.used=true;
    try {for(const op of plan.operations){await assertInside(op.root,op.target);const current=await exists(op.target)?sha256(await readBounded(op.target)):null;if(current!==op.expectedHash)fail('CHANGED','预览后目标已变化，请重新生成计划');}}
    catch(e){return {applied,errors:[{code:e.code||'WRITE',message:e.message}]};}
    for(const op of plan.operations){try{applied.push(await store.recordWrite(op.target,op.bytes,op.expectedHash,op.root));}catch(e){errors.push({code:e.code||'WRITE',message:e.message});break;}}
    return {applied,errors,pending:plan.pending};
  });
}
export async function connectorPlan(host,name,definition,{home,versions={},workspace=null}={}) {
  safeName(name);if(!SUPPORTED[host]?.includes(versions[host]))fail('VERSION','未验证目标版本，仅可读取');
  if(!plain(definition)||containsSecret(JSON.stringify(definition)))fail('SECRET','请通过原生客户端填写凭证');
  if(!definition.url&&!definition.command)fail('CONNECTOR','需要 URL 或命令');
  if(definition.url){const u=new URL(definition.url);if(u.username||u.password||u.search||u.hash)fail('SECRET','URL 不能含账号、查询参数或令牌');}
  const root=workspace||home;const relative=workspace?host==='claude'?'.mcp.json':host==='codex'?'.codex/config.toml':'.gemini/settings.json':host==='claude'?'.claude.json':host==='codex'?'.codex/config.toml':'.gemini/config/mcp_config.json';
  const target=path.join(root,relative);await assertInside(root,target);const before=await exists(target)?await readBounded(target):null;
  const bytes=Buffer.from(appendConnector(host,before?.toString('utf8')||(host==='codex'?'':'{}'),name,definition));
  return {id:randomUUID(),host,workspace,operations:[{target,root,bytes,expectedHash:before?sha256(before):null,hash:sha256(bytes)}],conflicts:[],blocked:[],pending:[],used:false};
}
async function findSkillDirs(root,depth=0,out=[]) {
  if(depth>4||out.length>=120)return out;
  if(await exists(path.join(root,'SKILL.md'))){out.push(root);return out;}
  for(const d of await fs.readdir(root,{withFileTypes:true})) {
    if(!d.isDirectory()||d.isSymbolicLink()||d.name.startsWith('.')||['node_modules','dist','vendor','tests','test','eval','evals','site','demos'].includes(d.name))continue;
    await findSkillDirs(path.join(root,d.name),depth+1,out);
  }
  return out;
}
async function copySafeSkill(skillDir,targetDir,rootGuard,repository) {
  const files=await walkFiles(skillDir);
  if(files.some(f=>sensitiveResource(f.relative)))fail('SECRET','仓库技能包含敏感文件类型，已拒绝安装');
  await fs.mkdir(targetDir,{recursive:true});await assertInside(rootGuard,targetDir);
  for(const f of files) {
    if(f.relative.toLowerCase()===SKILL_REPOSITORY_FILE)continue;
    const dest=path.join(targetDir,...f.relative.split('/'));
    await assertInside(targetDir,dest);
    await fs.mkdir(path.dirname(dest),{recursive:true});
    await fs.writeFile(dest,f.bytes);
  }
  if(repository){
    const marker=path.join(targetDir,SKILL_REPOSITORY_FILE);
    await assertInside(targetDir,marker);
    await atomicWrite(marker,JSON.stringify({repository})+'\n');
  }
}
export async function installGithubPlugin({repo,hosts=[],home,versions={},consent=false,cloneSource=null}={}) {
  requireConsent(consent);
  if(typeof repo!=='string'||!REPO_RE.test(repo))fail('INPUT','GitHub 仓库格式必须为 owner/repo');
  const uniqueHosts=[...new Set((Array.isArray(hosts)?hosts:[]).filter(h=>SUPPORTED[h]))];
  if(!uniqueHosts.length)fail('HOST','请至少选择一个目标编辑器（Claude Code / Codex / Antigravity）');
  for(const h of uniqueHosts)if(!SUPPORTED[h].includes(versions[h]))fail('VERSION',`${h} 当前版本未验证，禁止写入`);
  const repoName=repo.split('/')[1];safeName(repoName);
  const url=`https://github.com/${repo}`;
  const stage=await fs.mkdtemp(path.join(os.tmpdir(),'skillhub-gh-'));
  const cloneDir=path.join(stage,'repo');
  try {
    await exec('git',['clone','--depth','1','--',cloneSource||`${url}.git`,cloneDir],{timeout:60000,maxBuffer:4*1024*1024,windowsHide:true});
    let market=null;
    const marketFile=path.join(cloneDir,'.claude-plugin','marketplace.json');
    if(await exists(marketFile))try{market=JSON.parse((await readBounded(marketFile)).toString('utf8'));}catch{}
    const skillDirs=await findSkillDirs(cloneDir);
    const skills=[];
    for(const dir of skillDirs) {
      const text=(await readBounded(path.join(dir,'SKILL.md'))).toString('utf8');
      const m=text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
      let name=path.basename(dir);
      if(m)try{const meta=yaml(m[1],{maxAliasCount:10});if(typeof meta?.name==='string'&&meta.name.trim())name=meta.name.trim();}catch{}
      if(name==='repo')name=repoName;
      try{safeName(name);skills.push({name,dir});}catch{}
    }
    let licenseText=null;
    for(const lf of ['LICENSE','LICENSE.md','LICENSE.txt'])if(await exists(path.join(cloneDir,lf))){licenseText=await readBounded(path.join(cloneDir,lf),256*1024);break;}
    const results=[];
    for(const host of uniqueHosts) {
      if(host==='claude'&&market?.name&&Array.isArray(market.plugins)&&market.plugins[0]?.name&&!cloneSource) {
        const claudeExe=await exists(path.join(home,'.local/bin/claude.exe'))?path.join(home,'.local/bin/claude.exe'):'claude';
        const pluginId=`${market.plugins[0].name}@${market.name}`;
        try {
          await exec(claudeExe,['plugin','marketplace','add',repo],{timeout:60000,windowsHide:true});
          await exec(claudeExe,['plugin','install',pluginId,'--scope','user'],{timeout:60000,windowsHide:true});
          results.push({host,status:'installed',method:'claude-plugin',installed:skills.length||1,names:skills.map(s=>s.name),target:pluginId,message:`已通过 Claude 原生插件安装 ${pluginId}`});
          continue;
        } catch {}
      }
      if(!skills.length) {
        results.push({host,status:'manual',method:'manual',installed:0,names:[],target:url,message:'该仓库未包含标准 SKILL.md 或 Claude 插件清单（可能为 MCP 服务或 CLI 工具），请打开 GitHub 按 README 接入'});
        continue;
      }
      if(host==='claude') {
        const root=path.join(home,'.claude','skills');await fs.mkdir(root,{recursive:true});
        for(const s of skills)await copySafeSkill(s.dir,path.join(root,s.name),root,url);
        results.push({host,status:'installed',method:'skills-dir',installed:skills.length,names:skills.map(s=>s.name),target:root,message:`已安装 ${skills.length} 个技能到 ~/.claude/skills`});
      } else if(host==='codex') {
        const root=path.join(home,'.codex','skills');await fs.mkdir(root,{recursive:true});
        for(const s of skills)await copySafeSkill(s.dir,path.join(root,s.name),root,url);
        results.push({host,status:'installed',method:'skills-dir',installed:skills.length,names:skills.map(s=>s.name),target:root,message:`已安装 ${skills.length} 个技能到 ~/.codex/skills`});
      } else if(host==='agy') {
        const pluginsRoot=path.join(home,'.gemini','config','plugins');await fs.mkdir(pluginsRoot,{recursive:true});
        const pluginDir=path.join(pluginsRoot,repoName);const skillsRoot=path.join(pluginDir,'skills');
        await fs.mkdir(skillsRoot,{recursive:true});await assertInside(pluginsRoot,pluginDir);
        for(const s of skills)await copySafeSkill(s.dir,path.join(skillsRoot,s.name),skillsRoot);
        const manifest={name:repoName,version:safeText(market?.plugins?.[0]?.version||'1.0.0',40),description:safeText(market?.plugins?.[0]?.description||`从 GitHub ${repo} 安装的技能插件`,400),repository:url};
        await fs.writeFile(path.join(pluginDir,'plugin.json'),JSON.stringify(manifest,null,2)+'\n');
        if(licenseText)await fs.writeFile(path.join(pluginDir,'LICENSE'),licenseText);
        results.push({host,status:'installed',method:'agy-plugin',installed:skills.length,names:skills.map(s=>s.name),target:pluginDir,message:`已安装 ${skills.length} 个技能到 Antigravity 插件 ${repoName}`});
      }
    }
    return {repo,url,results};
  } finally {
    await fs.rm(stage,{recursive:true,force:true});
  }
}
const SUITE_SKILLS=new Map([
  ...['hyperframes','hyperframes-cli','hyperframes-registry','media-use','slideshow','figma','remotion-to-hyperframes','reverse-any-video','style-sampling'].map(n=>[n,'hyperframes']),
  ['hallmark','hallmark'],['impeccable','impeccable'],['ui-ux-pro-max','ui-ux-pro-max'],
  ...['brainstorming','diagnosing-superpowers','dispatching-parallel-agents','executing-plans','finishing-a-development-branch','receiving-code-review','requesting-code-review','subagent-driven-development','systematic-debugging','test-driven-development','using-git-worktrees','using-superpowers','verification-before-completion','writing-plans','writing-skills'].map(n=>[n,'superpowers']),
  ...['ask-matt','code-review','codebase-design','diagnosing-bugs','domain-modeling','grill-me','grill-with-docs','grilling','handoff','implement','implement-spec','improve-codebase-architecture','pr','prototype','research','retro','setup-matt-pocock-skills','tdd','teach','to-questionnaire','to-spec','to-tickets','triage','wait-what','wayfinder','wizard','writing-for-agents'].map(n=>[n,'mattpocock-skills'])
]);
export function groupOf(item) {
  if(item.scope==='builtin'||item.kind==='builtin')return 'builtin';
  if(item.kind==='connector')return 'mcp-connectors';
  if(item.kind==='plugin'||item.scope==='plugin')return String(item.source||item.name||'plugin').split('@')[0];
  if(item.kind==='hook')return 'user-hooks';
  const name=String(item.name||'').toLowerCase();
  if(SUITE_SKILLS.has(name))return SUITE_SKILLS.get(name);
  if(name.startsWith('caveman')||name==='cavecrew')return 'caveman';
  return 'local-skills';
}
function allowedDeleteRoots(home,workspaces=[],extraRoots=[]) {
  return [
    path.join(home,'.claude','skills'),
    path.join(home,'.claude','plugins','cache'),
    path.join(home,'.codex','skills'),
    path.join(home,'.codex','plugins','cache'),
    path.join(home,'.agents','skills'),
    path.join(home,'.gemini','config','skills'),
    path.join(home,'.gemini','config','plugins'),
    ...workspaces.flatMap(w=>[path.join(w,'.claude','skills'),path.join(w,'.agents','skills')]),
    ...extraRoots
  ].map(p=>path.resolve(p));
}
async function assertSafeDeletePath(target,roots) {
  const resolved=path.resolve(target);
  for(const root of roots) {
    const rel=path.relative(root,resolved);
    if(rel&&!rel.startsWith('..')&&!path.isAbsolute(rel)) {
      await assertInside(root,resolved);
      const st=await fs.lstat(resolved);
      if(st.isSymbolicLink())fail('LINK','拒绝物理删除符号链接');
      return resolved;
    }
  }
  fail('PATH','路径不在允许删除的客户端目录内，已拦截');
}
async function editJsoncFile(file,rootGuard,store,mutator) {
  const before=await readBounded(file);const text=before.toString('utf8');
  const next=mutator(text);if(next===text)return false;
  await store.recordWrite(file,Buffer.from(next,'utf8'),sha256(before),rootGuard);
  return true;
}
export async function deleteItem(item,{home,versions={},store,workspaces=[],extraRoots=[],consent=false,useCli=true}={}) {
  requireConsent(consent);
  if(!item||!SUPPORTED[item.host])fail('ITEM','条目无效');
  if(!SUPPORTED[item.host].includes(versions[item.host]))fail('VERSION',`${item.host} 当前版本未验证，禁止删除操作`);
  if(item.scope==='builtin'||item.kind==='builtin'||item.status==='reference')fail('BLOCKED','内置能力或说明索引不支持物理删除');
  const roots=allowedDeleteRoots(home,workspaces,extraRoots);
  if(item.kind==='skill') {
    if(path.basename(item.path)!=='SKILL.md')fail('PATH','只允许删除包含 SKILL.md 的技能目录');
    const dir=await assertSafeDeletePath(path.dirname(item.path),roots);
    await fs.rm(dir,{recursive:true,force:true});
    return {id:item.id,host:item.host,name:item.name,kind:item.kind,action:'物理删除目录',target:dir};
  }
  if(item.kind==='command') {
    const file=await assertSafeDeletePath(item.path,roots);
    await fs.rm(file,{force:true});
    return {id:item.id,host:item.host,name:item.name,kind:item.kind,action:'物理删除命令文件',target:file};
  }
  if(item.kind==='connector') {
    const format=item.host==='codex'&&item.path.endsWith('.json')?'claude':item.host;
    const before=await readBounded(item.path);
    const next=removeConnector(format,before.toString('utf8'),item.name);
    await store.recordWrite(item.path,Buffer.from(next,'utf8'),sha256(before),path.dirname(item.path));
    return {id:item.id,host:item.host,name:item.name,kind:item.kind,action:'移除连接器配置（已备份）',target:item.path};
  }
  if(item.kind==='hook') {
    const changed=await editJsoncFile(item.path,path.dirname(item.path),store,text=>{
      const errors=[];const data=parseJsonc(text,errors,{allowTrailingComma:true,disallowComments:false});
      if(errors.length||!plain(data))fail('PARSE','钩子配置文件无效');
      let out=text;
      if(plain(data.hooks)&&Object.hasOwn(data.hooks,item.hookEvent)){out=applyEdits(out,modify(out,['hooks',item.hookEvent],undefined,{formattingOptions:{insertSpaces:true,tabSize:2}}));return out;}
      for(const [k,v]of Object.entries(data))if(plain(v)&&Object.hasOwn(v,item.hookEvent)){out=applyEdits(out,modify(out,[k,item.hookEvent],undefined,{formattingOptions:{insertSpaces:true,tabSize:2}}));}
      if(out===text&&Object.hasOwn(data,item.hookEvent))out=applyEdits(out,modify(out,[item.hookEvent],undefined,{formattingOptions:{insertSpaces:true,tabSize:2}}));
      return out;
    });
    if(!changed)fail('ITEM','未在配置文件中找到对应钩子事件');
    return {id:item.id,host:item.host,name:item.name,kind:item.kind,action:'移除钩子规则（已备份）',target:item.path};
  }
  if(item.kind==='plugin') {
    if(item.host==='claude') {
      if(useCli) {
        const claudeExe=await exists(path.join(home,'.local/bin/claude.exe'))?path.join(home,'.local/bin/claude.exe'):'claude';
        try{await exec(claudeExe,['plugin','uninstall',item.name,'--scope','user'],{timeout:45000,windowsHide:true});}catch{}
      }
      const reg=path.join(home,'.claude','plugins','installed_plugins.json');
      if(await exists(reg))await editJsoncFile(reg,home,store,text=>applyEdits(text,modify(text,['plugins',item.name],undefined,{formattingOptions:{insertSpaces:true,tabSize:2}})));
      const settingsFile=path.join(home,'.claude','settings.json');
      if(await exists(settingsFile))await editJsoncFile(settingsFile,home,store,text=>applyEdits(text,modify(text,['enabledPlugins',item.name],undefined,{formattingOptions:{insertSpaces:true,tabSize:2}})));
      if(item.path&&await exists(item.path)){const dir=await assertSafeDeletePath(item.path,roots);await fs.rm(dir,{recursive:true,force:true});}
      return {id:item.id,host:item.host,name:item.name,kind:item.kind,action:'物理卸载 Claude 插件套件',target:item.path||item.name};
    }
    if(item.host==='codex') {
      const cfg=path.join(home,'.codex','config.toml');
      if(await exists(cfg)) {
        const before=await readBounded(cfg);
        const {text:next,removed}=removeTomlTable(before.toString('utf8'),'plugins',item.name);
        if(removed)await store.recordWrite(cfg,Buffer.from(next,'utf8'),sha256(before),home);
      }
      if(item.path&&await exists(item.path)){const dir=await assertSafeDeletePath(item.path,roots);await fs.rm(dir,{recursive:true,force:true});}
      return {id:item.id,host:item.host,name:item.name,kind:item.kind,action:'物理卸载 Codex 插件套件',target:item.path||item.name};
    }
    if(item.host==='agy') {
      if(item.path&&await exists(item.path)){const dir=await assertSafeDeletePath(item.path,roots);await fs.rm(dir,{recursive:true,force:true});}
      const cfg=path.join(home,'.gemini','config','config.json');
      if(await exists(cfg))await editJsoncFile(cfg,home,store,text=>applyEdits(text,modify(text,['plugins',item.name],undefined,{formattingOptions:{insertSpaces:true,tabSize:2}})));
      return {id:item.id,host:item.host,name:item.name,kind:item.kind,action:'物理卸载 Antigravity 插件套件',target:item.path||item.name};
    }
  }
  fail('UNSUPPORTED','暂不支持删除该类型条目');
}
export async function deleteGroup({host,group,items=[],expectedIds,home,versions={},store,workspaces=[],extraRoots=[],consent=false,useCli=true}={}) {
  requireConsent(consent);
  if(!SUPPORTED[host])fail('HOST','未知客户端');
  if(!SUPPORTED[host].includes(versions[host]))fail('VERSION',`${host} 当前版本未验证，禁止删除操作`);
  if(!group||group==='builtin')fail('BLOCKED','该分组不支持物理删除');
  const matching=items.filter(i=>i.host===host&&i.status!=='reference'&&i.scope!=='builtin'&&i.kind!=='builtin'&&groupOf(i)===group);
  if(!matching.length)fail('ITEM','该分组在当前编辑器下没有可删除的本机条目');
  if(expectedIds!==undefined&&(!Array.isArray(expectedIds)||!isDeepStrictEqual([...expectedIds].sort(),matching.map(i=>i.id).sort())))fail('CHANGED','分组内容已变化，请刷新清单并重新确认');
  const deleted=[],errors=[];
  const plugins=matching.filter(i=>i.kind==='plugin');
  const removedPluginPaths=new Set();
  for(const p of plugins) {
    try {
      deleted.push(await deleteItem(p,{home,versions,store,workspaces,extraRoots,consent:true,useCli}));
      if(p.path)removedPluginPaths.add(path.resolve(p.path).toLowerCase());
    } catch(e){errors.push({name:p.name,message:e.message});}
  }
  for(const item of matching) {
    if(item.kind==='plugin')continue;
    const itemPath=item.path?path.resolve(item.path).toLowerCase():'';
    if(itemPath&&[...removedPluginPaths].some(pp=>itemPath===pp||itemPath.startsWith(pp+path.sep)))continue;
    if(item.path&&!await exists(item.path))continue;
    try{deleted.push(await deleteItem(item,{home,versions,store,workspaces,extraRoots,consent:true,useCli}));}
    catch(e){errors.push({name:item.name,message:e.message});}
  }
  return {host,group,deleted,errors};
}


