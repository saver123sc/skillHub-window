import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as jsonc } from 'jsonc-parser';
import { parse as toml } from 'smol-toml';
import { parse as yaml } from 'yaml';
import { clientRoots, connectorTemplate, HOSTS, readConnectorConfig } from './adapters.mjs';
import { assertInside, containsSecret, exists, fail, idFor, plain, readBounded, sha256, safeText } from './security.mjs';
const exec=promisify(execFile);
export const SUPPORTED={claude:['2.1.335','2.1.346'],codex:['0.172.0','0.173.0','0.177.4'],agy:['1.5.12','1.5.17','1.5.30']};
export const SKILL_REPOSITORY_FILE='.skillhub-repository.json';
const HOOK_EVENT_PURPOSE=Object.freeze({
  SessionStart:'会话启动或恢复时触发。',UserPromptSubmit:'用户提交提示词后、模型处理前触发。',Stop:'助手完成当前轮次时触发。',StopFailure:'助手当前轮次因错误无法正常完成时触发。',
  SubagentStart:'子代理启动时触发。',SubagentStop:'子代理结束时触发。',TeammateIdle:'团队成员进入空闲等待状态时触发。',PreToolUse:'工具调用开始前触发。',PostToolUse:'工具调用成功后触发。',
  PostToolUseFailure:'工具调用失败后触发。',PermissionRequest:'工具需要权限审批时触发。',PostCompact:'上下文压缩完成后触发。',PreCompact:'上下文压缩开始前触发。',
  Elicitation:'MCP 服务请求用户补充信息时触发。',ElicitationResult:'用户提交 MCP 补充信息后触发。',SessionEnd:'会话结束时触发。',PostToolBatch:'一组工具调用完成后触发。'
});
const MCP_PURPOSE=Object.freeze({
  'chrome-devtools':'通过 Chrome DevTools 检查和调试浏览器页面，支持页面交互、DOM 与运行状态检查。',
  codex_app:'Codex 桌面应用集成入口；当前配置已停用。',
  cua_repl:'持久 JavaScript 交互环境，可调用计算机使用能力并在多步操作间保留状态。',
  fast:'agy-fast 工具集，提供代码搜索、代码切片和研发检查等能力。',
  'magpie-memory':'持久化智能体记忆服务，用于保存和检索跨会话上下文。',
  'agy-fast':'agy-fast 工具集，提供代码搜索、代码切片和研发检查等能力。',
  'cua-driver':'桌面与应用操作服务，支持读取窗口状态、点击、输入和其他 UI 操作。',
  node_repl:'持久 Node.js 交互环境，适合运行短脚本和复用当前会话状态。',
  codegraph:'代码知识图谱查询服务，可追踪符号、定义及调用关系。'
});
function hookPurpose(event,matchers,count,source) {
  const purpose=HOOK_EVENT_PURPOSE[event]||'未识别的钩子事件；请保留原事件名，并核对对应客户端或插件文档确认触发时机。';
  return `${purpose} 事件：${event}；匹配条件：${matchers}；规则数：${count}；来源：${source}。`;
}
function mcpPurpose(name,disabled) {
  const purpose=MCP_PURPOSE[name]||`MCP 服务「${name}」：已发现配置，具体能力尚未识别。`;
  return `${purpose} ${disabled?'当前已停用。':'配置已发现；'}尚未验证服务启动、连接或授权。迁移后需在目标机器重新配置并授权。`;
}
export function githubRepoKey(value) {
  const source=typeof value==='string'?value:value?.url;
  if(typeof source!=='string')return '';
  const text=source.trim();
  const url=text.match(/^(?:https?:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)(?:[/?#].*)?$/iu);
  const repo=url?.[1]||text;
  return /^[\w.-]+\/[\w.-]+$/u.test(repo)?repo.replace(/\.git$/iu,'').toLowerCase():'';
}
export async function detectVersions(home=os.homedir()) {
  const candidates={claude:[path.join(home,'.local/bin/claude.exe')],codex:[path.join(home,'.codex/packages/standalone/current/bin/codex.exe')],agy:[path.join(home,'AppData/Local/magpie-agy-cli/agy.exe'),path.join(home,'AppData/Local/agy/bin/agy.exe')]};
  const tools=path.join(home,'.t3/tools/codex');
  try { for(const dir of await fs.readdir(tools)) candidates.codex.push(path.join(tools,dir,'bin/codex.exe')); } catch(e) { if(e.code!=='ENOENT') throw e; }
  const result={};
  for(const host of HOSTS) for(const file of candidates[host].reverse()) if(await exists(file)) {
    try { await assertInside(home,file); const out=await exec(file,['--version'],{timeout:10000,maxBuffer:8192,windowsHide:true}); result[host]=out.stdout.match(/\b\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0]||'unknown'; break; } catch { result[host]='unknown'; }
  }
  return result;
}
export async function scanCatalog({home=os.homedir(),workspaces=[],extraRoots=[],seed=[],translations={},versions={}}={}) {
  const roots=clientRoots(home,workspaces,extraRoots); const items=[]; const issues=[]; const seen=new Set(); let inspected=0;
  function issue(file,e) { issues.push({path:file,code:e.name?.startsWith('YAML')?'PARSE':e.code||'PARSE',message:e.code==='ENOENT'?'目录或文件不存在':e.code==='EACCES'?'无权限读取':safeText(e.message,250)}); }
  async function read(file,kind='json') { try { await assertInside(path.dirname(file),file); const s=(await readBounded(file)).toString('utf8').replace(/^﻿/u,''); if(kind==='text')return s; if(kind==='toml')return toml(s); const errors=[];const d=jsonc(s,errors,{allowTrailingComma:true});if(errors.length)fail('PARSE','JSON 配置无法解析');return d; } catch(e) { if(e.code!=='ENOENT')issue(file,e); return null; } }
  async function license(dir) {
    for(let i=0;i<7;i++,dir=path.dirname(dir)) for(const name of ['LICENSE','LICENSE.md','LICENSE.txt','LICENCE']) {
      try { const s=await readBounded(path.join(dir,name),128*1024); const text=s.toString('utf8'); if(/Permission is hereby granted, free of charge/iu.test(text))return {name:'MIT',file:path.join(dir,name)}; if(/Apache License[\s\S]*Version 2\.0/iu.test(text))return {name:'Apache-2.0',file:path.join(dir,name)}; if(/ISC License/iu.test(text))return {name:'ISC',file:path.join(dir,name)}; } catch(e) { if(e.code!=='ENOENT')return {name:'unknown'}; }
    } return {name:'unknown'};
  }
  async function addSkill(file,host,scope,source,enabled,kind='skill',version='') {
    const identity=idFor(host,scope,source,path.resolve(file)); if(seen.has(identity))return;seen.add(identity);
    const text=await read(file,'text'); if(text===null)return;
    try {
      const match=text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
      if(!match)fail('PARSE','缺少 SKILL.md 前置信息');
      const meta=yaml(match[1],{maxAliasCount:10}); if(plain(meta)&&kind==='command'&&!meta.name)meta.name=path.basename(file,'.md'); if(!plain(meta)||typeof meta.name!=='string'||typeof meta.description!=='string')fail('PARSE','技能名称或说明格式不正确');
      const hash=sha256(Buffer.from(text)); const lic=await license(path.dirname(file));
      if(lic.name==='unknown'&&typeof meta.license==='string'&&/^(MIT|Apache-2.0|ISC|BSD-3-Clause)$/u.test(meta.license))lic.name=meta.license;
      const known=seed.find(s=>s.name===meta.name&&(!s.host||s.host===host));const tr=translations[identity];
      const zh=tr?.hash===hash?tr.text:known?.description===meta.description?known.zh||'':/[㐀-鿿]/u.test(meta.description)?meta.description:'';
      const marker=path.join(path.dirname(file),SKILL_REPOSITORY_FILE);
      const installed=source==='local'&&await exists(marker)?await read(marker):null;
      const repository=githubRepoKey(installed?.repository)||githubRepoKey(meta.repository)||githubRepoKey(meta.metadata?.repository);
      items.push({id:identity,kind,host,scope,source,repository,path:file,name:meta.name,invocation:host==='claude'?'/'+(scope==='plugin'?source.split('@')[0]+':':'')+meta.name:host==='codex'?'$'+(scope==='plugin'?source.split('@')[0]+':':'')+meta.name:meta.name,description:safeText(meta.description),zh,hash,version,status:enabled?'discovered':'disabled',translationStatus:tr&&tr.hash!==hash?'stale':zh?'translated':'pending',license:lic.name,licenseFile:lic.file||null,transferable:kind==='skill'&&scope!=='plugin'&&lic.name!=='unknown',enabled});
    } catch(e) {issue(file,e);}
  }
  async function traverse(root,host,scope,source,enabled=true,depth=0,kind='skill',version='') {
    try {
      if(++inspected>20000)fail('LIMIT','扫描目录数量达到上限');
      await assertInside(root,root);
      if(await exists(path.join(root,'SKILL.md'))) {await addSkill(path.join(root,'SKILL.md'),host,scope,source,enabled,kind,version);return;}
      if(depth>=5)return;
      const dirs=await fs.readdir(root,{withFileTypes:true});
      for(const d of dirs) if(d.isDirectory()&&!d.name.startsWith('.')&&!['node_modules','vendor','dist','.git'].includes(d.name))await traverse(path.join(root,d.name),host,scope,source,enabled,depth+1,kind,version);
    }catch(e){issue(root,e);}
  }
  async function connectors(file,host,scope,format=host) {
    const text=await read(file,'text');if(text===null)return;
    try {for(const [name,definition]of Object.entries(readConnectorConfig(format,text))) {
      if(!plain(definition))fail('PARSE','连接器定义不是对象');
      let preview=null;try{preview=connectorTemplate(definition);}catch{}
      const disabled=definition.enabled===false||definition.disabled===true;
      const description=mcpPurpose(name,disabled);
      items.push({id:idFor(host,file,name),kind:'connector',host,scope,source:'MCP',path:file,name,invocation:name,description,zh:description,hash:sha256(Buffer.from(JSON.stringify(definition))),status:disabled?'disabled':'configured',license:'configuration',transferable:!!preview&&!disabled,definition,connectorPreview:preview});
    }}catch(e){issue(file,e);}
  }
  async function scanHooks(file,host,scope,source,enabled=true,version='') {
    if(!await exists(file))return;
    const data=await read(file);if(!plain(data))return;
    const rawText=await read(file,'text');if(rawText===null)return;
    const hash=sha256(Buffer.from(rawText));
    const groups=plain(data.hooks)?{default:data.hooks}:data;
    const events=new Map();
    for(const [k,v]of Object.entries(groups)) {
      if(Array.isArray(v))events.set(k,[...(events.get(k)||[]),...v]);
      else if(plain(v))for(const [ev,arr]of Object.entries(v))if(Array.isArray(arr))events.set(ev,[...(events.get(ev)||[]),...arr]);
    }
    const prefix=source.split('@')[0];
    for(const [event,rules]of events) {
      if(!rules.length)continue;
      const matchers=[...new Set(rules.map(r=>typeof r?.matcher==='string'&&r.matcher?r.matcher:'*'))].slice(0,5).join(', ');
      const id=idFor('hook',host,source,file,event);if(seen.has(id))continue;seen.add(id);
      const zh=hookPurpose(event,matchers,rules.length,source);
      items.push({id,kind:'hook',host,scope,source,path:file,name:`${prefix}:${event}`,invocation:`自动触发 (${event})`,description:zh,zh,hash,version,status:enabled?'configured':'disabled',translationStatus:'translated',license:'configuration',transferable:false,enabled,hookEvent:event,hookMatchers:matchers,hookCount:rules.length});
    }
  }
  const claudeSettings=await read(path.join(home,'.claude/settings.json'))||{};
  const codexSettings=await read(path.join(home,'.codex/config.toml'),'toml')||{};
  if(plain(claudeSettings.hooks))await scanHooks(path.join(home,'.claude/settings.json'),'claude','user','settings.json',true);
  for(const host of HOSTS)for(const root of roots[host])await traverse(root,host,workspaces.some(w=>root.startsWith(w+path.sep))?'project':'user','local');
  const installed=await read(path.join(home,'.claude/plugins/installed_plugins.json'));
  const claudeMarkets=await read(path.join(home,'.claude/plugins/known_marketplaces.json'))||{};
  for(const [id,records]of Object.entries(installed?.plugins||{}))for(const p of Array.isArray(records)?records:[])if(typeof p.installPath==='string') {
    const enabled=claudeSettings.enabledPlugins?.[id]!==false;
    const manifest=await read(path.join(p.installPath,'.claude-plugin/plugin.json'))||{};
    const marketSource=claudeMarkets[id.split('@')[1]]?.source;
    const repository=await exists(p.installPath)?githubRepoKey(manifest.repository)||githubRepoKey(marketSource?.repo||marketSource?.url):'';
    items.push({id:idFor('plugin','claude',id,p.installPath),kind:'plugin',host:'claude',scope:p.scope||'user',source:id,repository,path:p.installPath,name:id,invocation:'/plugin',description:'完整插件。请使用客户端原生安装；不能将插件目录当成独立技能复制。',zh:'插件安装记录',version:p.version||'',status:enabled?'configured':'disabled',transferable:false});
    await traverse(await exists(path.join(p.installPath,'skills'))?path.join(p.installPath,'skills'):p.installPath,'claude','plugin',id,enabled,0,'skill',p.version||'');
    if(await exists(path.join(p.installPath,'commands'))) { const files=await fs.readdir(path.join(p.installPath,'commands'));for(const name of files.filter(n=>n.endsWith('.md')))await addSkill(path.join(p.installPath,'commands',name),'claude','plugin',id,enabled,'command',p.version||''); }
    const hookFiles=Array.isArray(manifest.hooks)?manifest.hooks:typeof manifest.hooks==='string'?[manifest.hooks]:['hooks/hooks.json'];
    for(const hf of hookFiles)if(typeof hf==='string'){
      const file=path.resolve(p.installPath,hf);
      try {await assertInside(p.installPath,file);await scanHooks(file,'claude','plugin',id,enabled,p.version||'');}
      catch(e){issue(file,e);}
    }
    if(await exists(path.join(p.installPath,'.mcp.json')))await connectors(path.join(p.installPath,'.mcp.json'),'claude','plugin');
  }
  const cache=path.join(home,'.codex/plugins/cache');
  try {for(const market of await fs.readdir(cache))for(const plugin of await fs.readdir(path.join(cache,market))) {
    const id=plugin+'@'+market;const setting=codexSettings.plugins?.[id];if(!setting)continue;
    const base=path.join(cache,market,plugin);const versionsFound=(await fs.readdir(base)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}));
    if(!versionsFound.length)continue;const root=path.join(base,versionsFound[0]);const enabled=setting.enabled!==false;
    const manifest=await read(path.join(root,'.codex-plugin/plugin.json'))||{};
    const marketplace=codexSettings.marketplaces?.[market];
    const repository=githubRepoKey(manifest.repository)||(marketplace?.source_type==='git'?githubRepoKey(marketplace.source):'');
    items.push({id:idFor('plugin','codex',id),kind:'plugin',host:'codex',scope:'plugin',source:id,repository,path:root,name:id,description:'完整 Codex 插件，采用原生安装与更新机制。',zh:'完整插件；不自动转换',status:enabled?'configured':'disabled',version:versionsFound[0],transferable:false});
    await traverse(path.join(root,'skills'),'codex','plugin',id,enabled,0,'skill',versionsFound[0]);
    for(const hf of ['hooks/codex-hooks.json','hooks/claude-codex-hooks.json'])await scanHooks(path.join(root,hf),'codex','plugin',id,enabled,versionsFound[0]);
    if(await exists(path.join(root,'.mcp.json')))await connectors(path.join(root,'.mcp.json'),'codex','plugin','claude');
  }}catch(e){issue(cache,e);}
  const agyConfig=await read(path.join(home,'.gemini/config/config.json'))||{}; const agyPlugins=path.join(home,'.gemini/config/plugins');
  try {for(const plugin of await fs.readdir(agyPlugins)){
    const root=path.join(agyPlugins,plugin); const manifest=await read(path.join(root,'.claude-plugin/plugin.json'))||await read(path.join(root,'plugin.json'))||{};const enabled=agyConfig.plugins?.[plugin]?.enabled!==false;
    items.push({id:idFor('plugin','agy',root),kind:'plugin',host:'agy',scope:'plugin',source:plugin,repository:githubRepoKey(manifest.repository),path:root,name:plugin,description:'Antigravity 插件目录；当前仅文件证据，未验证运行。',zh:'插件目录（发现不等于加载）',status:enabled?'discovered':'disabled',version:manifest.version||'',transferable:false});
    await traverse(path.join(root,'skills'),'agy','plugin',plugin,enabled);
    await scanHooks(path.join(root,'hooks.json'),'agy','plugin',plugin,enabled,manifest.version||'');
    if(await exists(path.join(root,'mcp_config.json')))await connectors(path.join(root,'mcp_config.json'),'agy','plugin');
  }}catch(e){issue(agyPlugins,e);}
  for(const prefix of ['antigravity','antigravity-cli'])await traverse(path.join(home,'.gemini',prefix,'builtin/skills'),'agy','builtin',prefix,true,0,'builtin');
  for(const [host,file]of [['claude','.claude.json'],['codex','.codex/config.toml'],['agy','.gemini/config/mcp_config.json'],['agy','.gemini/settings.json']])await connectors(path.join(home,file),host,'user');
  for(const w of workspaces)for(const [host,file]of [['claude','.mcp.json'],['codex','.codex/config.toml'],['agy','.gemini/settings.json']])await connectors(path.join(w,file),host,'project');
  const discovered=items.slice();
  for(const s of seed)if(!discovered.some(i=>i.host===s.host&&i.name===s.name&&i.invocation===s.invocation)){
    const id=idFor('seed',s.host,s.id||s.invocation||s.name),hash=sha256(Buffer.from(s.description||'')),tr=translations[id];
    items.push({...s,id,hash,zh:tr?.hash===hash?tr.text:s.zh||'',translationStatus:tr&&tr.hash!==hash?'stale':tr||s.zh?'translated':'pending',kind:'reference',status:'reference',transferable:false,source:'可分发说明索引'});
  }
  return {items,issues,scannedAt:new Date().toISOString(),clients:HOSTS.map(host=>({host,version:versions[host]||'unknown',writable:SUPPORTED[host].includes(versions[host]),evidence:versions[host]?'版本探测':'未检测版本，仅只读盘点'}))};
}
export function publicItem(item) { const {definition,licenseFile,...rest}=item;return rest; }
