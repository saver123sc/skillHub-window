import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { parse as parseJsonc, modify, applyEdits } from 'jsonc-parser';
import { containsSecret, fail, plain, safeText } from './security.mjs';
export const HOSTS = Object.freeze(['claude','codex','agy']);
export function clientRoots(home, workspaces = [], extraRoots = []) {
  return {
    claude: [...new Set([path.join(home,'.claude','skills'), ...workspaces.map(p=>path.join(p,'.claude','skills')), ...extraRoots])],
    codex: [...new Set([path.join(home,'.agents','skills'), path.join(home,'.codex','skills'), ...workspaces.map(p=>path.join(p,'.agents','skills')), ...extraRoots])],
    agy: [...new Set([path.join(home,'.agents','skills'), path.join(home,'.gemini','config','skills'), ...workspaces.map(p=>path.join(p,'.agents','skills')), ...extraRoots])]
  };
}
export function readConnectorConfig(host, text) {
  try {
    if (host === 'claude') { const errors=[]; const value=parseJsonc(text,errors,{allowTrailingComma:true,disallowComments:false}); if(errors.length||!plain(value)||value.mcpServers !== undefined&&!plain(value.mcpServers)) fail('PARSE','Claude MCP JSONC 无效'); return value.mcpServers || {}; }
    if (host === 'agy') { const value=JSON.parse(text); if(!plain(value)||value.mcpServers !== undefined&&!plain(value.mcpServers)) fail('PARSE','Antigravity MCP JSON 无效'); return value.mcpServers||{}; }
    if (host === 'codex') { const value=parseToml(text); if(!plain(value)||value.mcp_servers !== undefined&&!plain(value.mcp_servers)) fail('PARSE','Codex MCP TOML 无效'); return value.mcp_servers||{}; }
  } catch (e) { if(e.code) throw e; fail('PARSE','连接器配置无法解析'); }
  fail('HOST','未知客户端');
}
export function connectorTemplate(raw) {
  if(!plain(raw))fail('CONNECTOR','连接器格式无效');
  const definition={},needsSetup=[];
  if(raw.url||raw.serverUrl||raw.httpUrl){const u=new URL(raw.url||raw.serverUrl||raw.httpUrl);if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))fail('URL','远程连接器必须使用 HTTPS');definition.url=u.origin;needsSetup.push('完整目标 URL（须重新核对路径）');}
  else if(typeof raw.command==='string'){definition.command=path.win32.basename(raw.command);if(raw.command!==definition.command)needsSetup.push('目标命令路径');definition.args=(Array.isArray(raw.args)?raw.args:[]).map(()=>'[目标机器重新设置]');if(definition.args.length)needsSetup.push('全部参数');}
  else fail('CONNECTOR','未知传输，禁止自动导出');
  for(const field of ['env','headers'])if(raw[field]){definition[field]=Object.fromEntries(Object.keys(raw[field]).map(k=>[k,'[目标机器重新设置]']));needsSetup.push(field);}
  return {definition,needsSetup};
}
export function appendConnector(host, text, name, template) {
  if(!/^[\p{L}\p{N}_.-]{1,64}$/u.test(name)) fail('NAME','连接器名称不合法');
  if(!plain(template)||containsSecret(JSON.stringify(template))||Object.keys(template).some(k=>!['type','command','args','url'].includes(k))) fail('SECRET','仅允许无凭证的基础连接器定义');
  if(Boolean(template.url)===Boolean(template.command))fail('CONNECTOR','必须选择一种连接器传输方式');
  if(template.url){
    if(typeof template.url!=='string'||template.args!==undefined||template.type&&!['http','sse'].includes(template.type))fail('CONNECTOR','HTTP 连接器格式无效');
    const u=new URL(template.url);
    if(u.username||u['pass'+'word']||u.search||u.hash)fail('SECRET','URL 不允许账号、查询参数或令牌');
    if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))fail('URL','远程连接器必须使用 HTTPS');
  }else if(typeof template.command!=='string'||!template.command.trim()||/[\r\n\0]/u.test(template.command)||template.type&&template.type!=='stdio'||template.args!==undefined&&(!Array.isArray(template.args)||template.args.some(x=>typeof x!=='string'||/(?:^|[-_])(?:token|api[-_]?key|pass(?:word|wd)|secret|authorization)(?:$|[=:_-])/iu.test(x))))fail('CONNECTOR','命令参数格式无效或可能包含凭证，请在原生客户端设置');
  const clean={definition:{...template}};
  if(host==='claude'&&template.url&&!template.type)clean.definition.type='http';
  if(host==='claude'||host==='agy') {
    const errors=[]; const root=parseJsonc(text,errors,{allowTrailingComma:true,disallowComments:false});
    if(errors.length||!plain(root)) fail('PARSE','配置格式无效');
    const servers=root.mcpServers||{}; if(!plain(servers)||Object.hasOwn(servers,name)) fail('CONFLICT','连接器名称冲突');
    const edits=modify(text,['mcpServers',name],clean.definition,{formattingOptions:{insertSpaces:true,tabSize:2}});
    return applyEdits(text,edits);
  }
  if(host==='codex') {
    const root=parseToml(text); const servers=root.mcp_servers||{};
    if(!plain(root)||!plain(servers)||Object.hasOwn(servers,name)) fail('CONFLICT','配置未知或连接器名称冲突');
    if(Object.hasOwn(root,'mcp_servers')&&!/^\s*\[\s*mcp_servers(?:\.|\s*\])/m.test(text))fail('UNSUPPORTED','不改写内联 MCP table，请使用原生客户端');
    const addition=stringifyToml({mcp_servers:{[name]:clean.definition}});
    const result=text+'\n\n'+addition;
    readConnectorConfig('codex',result);
    return result;
  }
  fail('UNSUPPORTED','该客户端暂不支持自动修改连接器配置');
}
export function removeTomlTable(text, section, key) {
  const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
  const keyPat=`(?:${esc(key)}|"${esc(key)}"|'${esc(key)}')`;
  const matchRe=new RegExp(`^\\s*\\[\\s*${esc(section)}\\s*\\.\\s*${keyPat}(?:\\s*\\.[^\\]]+)?\\s*\\]\\s*(?:#.*)?$`,'u');
  const lines=text.split(/\r?\n/u);const out=[];let skip=false,removed=false;
  for(const line of lines) {
    if(/^\s*\[/u.test(line)) {
      if(matchRe.test(line)){skip=true;removed=true;continue;}
      skip=false;
    }
    if(!skip)out.push(line);
  }
  const result=out.join('\n').replace(/\n{3,}/gu,'\n\n');
  parseToml(result);
  return {text:result,removed};
}
export function removeConnector(host, text, name) {
  if(host==='claude'||host==='agy') {
    const errors=[]; const root=parseJsonc(text,errors,{allowTrailingComma:true,disallowComments:false});
    if(errors.length||!plain(root)) fail('PARSE','配置格式无效');
    if(!plain(root.mcpServers)||!Object.hasOwn(root.mcpServers,name)) fail('ITEM','配置中未找到该连接器');
    const edits=modify(text,['mcpServers',name],undefined,{formattingOptions:{insertSpaces:true,tabSize:2}});
    return applyEdits(text,edits);
  }
  if(host==='codex') {
    const {text:next,removed}=removeTomlTable(text,'mcp_servers',name);
    if(!removed)fail('ITEM','TOML 中未找到可独立删除的连接器表（内联表请在原生客户端修改）');
    readConnectorConfig('codex',next);
    return next;
  }
  fail('UNSUPPORTED','该客户端暂不支持自动删除连接器配置');
}
export function pluginStatus(file, enabled=true) { return enabled ? 'discovered' : 'disabled'; }
export function homeFor(env=process.env) { return env.USERPROFILE || env.HOME || process.cwd(); }
export function dataDirectory(env=process.env) { const base=env.LOCALAPPDATA || path.join(homeFor(env),'AppData','Local'); return path.join(base,'SkillHubWindows','data'); }
export function portableRoot(importMetaUrl) { return path.resolve(path.dirname(new URL(importMetaUrl).pathname),'..'); }
export { parseYaml, stringifyYaml, parseToml };
