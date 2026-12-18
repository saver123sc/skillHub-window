const $=id=>document.getElementById(id);
let state,csrf,selected=new Set(),currentPlan,planRevision=0,activeStreamAbort=null,activeManageHost='claude';
const HOSTS={claude:'Claude Code',codex:'Codex',agy:'Antigravity'};
const KINDS={skill:'技能',plugin:'插件',command:'兼容命令',builtin:'内置技能',hook:'钩子',connector:'MCP 连接器',reference:'说明索引'};
const SCOPES={user:'用户',project:'工作区',plugin:'插件',builtin:'内置',local:'本机',index:'索引'};
const STATUS={discovered:'文件已发现',configured:'配置已登记',disabled:'已禁用',reference:'说明索引',pending:'待汉化',translated:'已有中文说明',stale:'译文待复核'};
const GROUP_LABELS={ecc:'ECC 全家桶',ponytail:'Ponytail 全家桶',superpowers:'Superpowers 套件','mattpocock-skills':'Matt Pocock 工程套件',hallmark:'Hallmark 设计技能',hyperframes:'HyperFrames 视频套件',impeccable:'Impeccable 界面套件','ui-ux-pro-max':'UI/UX Pro Max 套件','agy-fast':'agy-fast 提速插件','obsidian-prism':'Obsidian Prism 主题插件','skill-zh-localize':'中文汉化插件',caveman:'Caveman 套件','local-skills':'个人独立技能','mcp-connectors':'MCP 连接器','user-hooks':'全局钩子',builtin:'客户端内置能力'};
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
let statusRevision=0,statusTimer=null;
function iconSvg(name){
  const ns='http://www.w3.org/2000/svg';const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','18');svg.setAttribute('height','18');svg.setAttribute('aria-hidden','true');
  svg.setAttribute('fill',name==='star'?'currentColor':'none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.8');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
  if(name==='warning'){const circle=document.createElementNS(ns,'circle');circle.setAttribute('cx','12');circle.setAttribute('cy','12');circle.setAttribute('r','9');const mark=document.createElementNS(ns,'path');mark.setAttribute('d','M12 8v5m0 4h.01');svg.append(circle,mark);}
  else{const path=document.createElementNS(ns,'path');path.setAttribute('d',name==='star'?'m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3z':'m5 12 4 4L19 6');svg.append(path);}
  return svg;
}
function status(text,error=false){
  const node=$('status');statusRevision++;clearTimeout(statusTimer);node.replaceChildren();
  const icon=iconSvg(error?'warning':'check');icon.classList.add('toast-icon');
  const message=el('span',String(text),'toast-copy');
  const close=el('button','×','toast-close');close.type='button';close.setAttribute('aria-label','关闭提示');close.addEventListener('click',()=>{clearTimeout(statusTimer);node.hidden=true;});
  node.append(icon,message,close);node.className='feedback-toast '+(error?'error':'success');node.setAttribute('role',error?'alert':'status');node.setAttribute('aria-live',error?'assertive':'polite');node.setAttribute('aria-atomic','true');node.hidden=false;
  if(!error)statusTimer=setTimeout(()=>{node.hidden=true;},4200);
}
async function copyText(text,label){
  try{await navigator.clipboard.writeText(text);status(`已复制${label}`);}
  catch{status('浏览器未授权剪贴板，请直接选中代码块复制',true);}
}
async function api(route,body){
  if(body!==undefined&&!csrf)throw new Error('正在读取本机清单，请稍后重试');
  const r=await fetch('/api/'+route,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await r.json();
  if(!r.ok)throw new Error(data.error||'请求失败');
  return data;
}
function action(id,fn,success){$(id).addEventListener('click',async()=>{const button=$(id);const before=statusRevision;try{button.disabled=true;const result=await fn();if(result!==false&&statusRevision===before)status(success||`${button.textContent.trim()} 已完成`);}catch(e){status(e.message,true);}finally{button.disabled=id==='export'&&!selected.size;}});}
function confirmDialog(message,{title='确认操作',confirmText='确认',danger=false}={}){
  const previousFocus=document.activeElement;
  const dialog=el('dialog',undefined,'action-dialog');
  dialog.setAttribute('aria-labelledby','action-dialog-title');
  dialog.setAttribute('aria-describedby','action-dialog-message');
  const shell=el('div',undefined,'dialog-shell');
  const head=el('div',undefined,'dialog-head');
  const heading=el('div');heading.append(el('p','操作确认','eyebrow'));
  const titleNode=el('h2',title);titleNode.id='action-dialog-title';heading.append(titleNode);
  const close=el('button','×','dialog-close secondary');close.type='button';close.setAttribute('aria-label','关闭确认窗口');
  head.append(heading,close);
  const copy=el('p',String(message),'dialog-message');copy.id='action-dialog-message';
  const actions=el('div',undefined,'dialog-actions');
  const cancel=el('button','取消','secondary');cancel.type='button';
  const accept=el('button',confirmText,danger?'danger':'');accept.type='button';
  actions.append(cancel,accept);shell.append(head,copy,actions);dialog.append(shell);
  return new Promise(resolve=>{
    let settled=false;
    const finish=accepted=>{
      if(settled)return;settled=true;
      if(dialog.open)dialog.close();dialog.remove();
      if(previousFocus?.isConnected&&typeof previousFocus.focus==='function')setTimeout(()=>previousFocus.focus({preventScroll:true}),0);
      if(!accepted)status('已取消操作');
      resolve(accepted);
    };
    cancel.addEventListener('click',()=>finish(false));
    close.addEventListener('click',()=>finish(false));
    accept.addEventListener('click',()=>finish(true));
    dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
    dialog.addEventListener('click',event=>{if(event.target===dialog)finish(false);});
    document.body.append(dialog);dialog.showModal();cancel.focus({preventScroll:true});
  });
}
function tab(name){
  document.querySelectorAll('.panel').forEach(n=>n.classList.toggle('active',n.id===name));
  document.querySelectorAll('nav button').forEach(n=>{
    const active=n.dataset.tab===name;
    n.classList.toggle('active',active);
    if(active)n.setAttribute('aria-current','page');else n.removeAttribute('aria-current');
  });
  window.scrollTo(0,0);
}
document.querySelectorAll('nav button').forEach(n=>n.addEventListener('click',()=>tab(n.dataset.tab)));
document.querySelectorAll('[data-example]').forEach(button=>button.addEventListener('click',()=>{
  const query=$('query');
  query.value=button.dataset.example;
  query.focus();
}));
$('configure-ai').addEventListener('click',()=>{tab('settings');$('ai-url').focus();});
$('browse-local').addEventListener('click',()=>{
  $('search').value='';
  $('catalog-host').value='';
  $('catalog-kind').value='';
  $('catalog-origin').value='local';
  renderCatalog();
  tab('catalog');
  $('search').focus();
});
function cleanTask(raw){return String(raw||'').replace(/\s+/g,' ').trim().slice(0,120)||'这里填写你的具体任务';}
function psArgument(text){return "'"+text.replaceAll("'","''")+"'";}
function groupLabel(g){return GROUP_LABELS[g]||`${g} 套件`;}
function sharedHosts(items,host){
  const paths=new Set(items.map(item=>item.path?.toLowerCase()).filter(Boolean));
  return [...new Set(state.catalog.items.filter(item=>item.host!==host&&paths.has(item.path?.toLowerCase())).map(item=>HOSTS[item.host]))];
}
function scoreBadge(rank,score){
  const s=Math.min(100,Math.max(1,Math.round(Number(score)||70)));
  const label=s>=85?'强烈推荐':s>=70?'推荐':'可选';
  const cls=s>=85?'score-badge':s>=70?'score-badge mid':'score-badge low';
  return el('span',`#${rank} · ${s}分 · ${label}`,cls);
}
function mcpSnippet(item){
  const def=item.connectorPreview?.definition;
  if(!def)return '';
  if(item.host==='codex'){
    const lines=[`[mcp_servers.${JSON.stringify(item.name)}]`];
    if(def.url)lines.push(`url = ${JSON.stringify(def.url)}`);
    else{
      if(def.command)lines.push(`command = ${JSON.stringify(def.command)}`);
      if(Array.isArray(def.args))lines.push(`args = ${JSON.stringify(def.args)}`);
    }
    return lines.join('\n');
  }
  return JSON.stringify({mcpServers:{[item.name]:def}},null,2);
}
function buildUsage(item,rawQuery=''){
  const hostName=HOSTS[item.host]||item.host||'对应客户端';
  const task=cleanTask(rawQuery);
  const blocks=[];
  let title=`${hostName} 调用示例`;
  let step='';
  if(item.kind==='hook'){
    title=`${hostName} 钩子（Hook）触发说明`;
    step=`配置中的触发阶段为 ${item.hookEvent||'客户端生命周期'}，匹配条件为 ${item.hookMatchers||'*'}。请在客户端核对加载和授权状态。`;
    if(item.path)blocks.push({label:'钩子规则配置文件路径',code:item.path,btn:'复制路径'});
    return {title,step,blocks};
  }
  if(item.kind==='connector'){
    title=`${hostName} MCP 连接器用法`;
    step=`在 ${hostName} 确认连接与授权后，可使用下方对话示例。`;
    blocks.push({label:`${hostName} 对话示例`,code:`请使用 ${item.name} 连接器完成：${task}`,btn:'复制对话命令'});
    const snippet=mcpSnippet(item);
    if(snippet)blocks.push({label:'脱敏配置参考，请补齐参数与授权',code:snippet,btn:'复制配置参考'});
    return {title,step,blocks};
  }
  if(item.kind==='plugin'){
    title=`${hostName} 插件管理用法`;
    step=`完整插件由 ${hostName} 原生加载管理，可在终端查看其包含的技能/钩子/MCP。`;
    return {title,step,blocks};
  }
  const isRef=item.status==='reference';
  const inv=item.invocation||item.name;
  let chatCmd='',cliCmd='';
  if(item.host==='claude'){
    const slash=inv.startsWith('/')?inv:'/'+inv;
    chatCmd=`${slash} ${task}`;
    cliCmd=`claude ${psArgument(chatCmd)}`;
  }else if(item.host==='codex'){
    const dollar=inv.startsWith('$')?inv:'$'+inv;
    chatCmd=`${dollar} ${task}`;
    cliCmd=`codex exec ${psArgument(chatCmd)}`;
  }else{
    chatCmd=`请使用 ${item.name} 技能处理：${task}`;
    cliCmd=`agy -p ${psArgument(chatCmd)}`;
  }
  step=isRef?'说明索引条目。请先从可信来源安装，再在客户端核对可用性。':'请先确认客户端已加载此技能，再使用示例。';
  blocks.push({label:`${hostName} 对话示例`,code:chatCmd,btn:'复制对话命令'});
  blocks.push({label:'PowerShell 示例',code:cliCmd,btn:'复制终端命令'});
  return {title,step,blocks};
}
async function confirmDeleteItem(item){
  const hostName=HOSTS[item.host]||item.host;
  const kindName=KINDS[item.kind]||item.kind;
  const shared=sharedHosts([item],item.host);
  const msg=`确认从 ${hostName} 物理删除以下${kindName}？\n\n名称：${item.name}\n路径：${item.path||'配置项'}${shared.length?'\n此文件也出现在 '+shared.join('、')+' 清单中。':''}\n\n目录删除无法通过恢复记录找回。配置类移除会自动留备份。`;
  if(!await confirmDialog(msg,{title:'确认物理删除',confirmText:'删除此项',danger:true}))return false;
  const r=await api('delete-item',{id:item.id,consent:true});
  await load();
  status(`已删除 ${item.name}（${r.action}）；如已打开 ${hostName} 请重启客户端生效`);
  return true;
}
async function confirmDeleteGroup(host,group,items){
  const hostName=HOSTS[host]||host;
  const label=groupLabel(group);
  const sample=items.slice(0,8).map(i=>`· [${KINDS[i.kind]||i.kind}] ${i.name}`).join('\n');
  const shared=sharedHosts(items,host);
  const msg=`确认从 ${hostName} 物理删除整组「${label}」？\n\n将删除 ${items.length} 条记录：\n${sample}${items.length>8?`\n…等共 ${items.length} 项`:''}${shared.length?'\n组内有文件也出现在 '+shared.join('、')+' 清单中。':''}\n\n目录删除无法通过恢复记录找回。`;
  if(!await confirmDialog(msg,{title:'确认删除整组',confirmText:'删除整组',danger:true}))return false;
  const r=await api('delete-group',{host,group,ids:items.map(item=>item.id),consent:true});
  await load();
  status(`已物理删除 ${hostName} 的「${label}」（成功 ${r.deleted.length} 项${r.errors.length?`，失败 ${r.errors.length} 项：${r.errors[0].message}`:''}）`,!!r.errors.length);
  return true;
}
function itemCard(item,reasons=[],isCatalog=false,rawQuery='',rank=null,score=null){
  const card=el('article',undefined,isCatalog?'item':'card recommendation-card');
  if(isCatalog){const box=el('input');box.type='checkbox';box.setAttribute('aria-label','选择 '+item.name);box.checked=selected.has(item.id);box.disabled=!item.transferable;box.addEventListener('change',()=>{if(box.checked)selected.add(item.id);else selected.delete(item.id);updateSelection();});card.append(box);}
  const content=el('div');content.append(el('h3',item.name));
  const tags=el('p');
  if(rank!==null&&score!==null)tags.append(scoreBadge(rank,score));
  tags.append(el('span',HOSTS[item.host]||item.host,'tag'),el('span',KINDS[item.kind]||item.kind||'技能','tag'));
  if(item.status!==item.kind)tags.append(el('span',STATUS[item.status]||item.status,'tag warning'));
  content.append(tags);
  content.append(el('p',item.zh||item.description||'暂无说明'));
  if(!item.zh&&['skill','reference'].includes(item.kind))content.append(el('span','待汉化','tag warning'));
  if(item.translationStatus==='stale')content.append(el('span','来源已变化，译文待复核','tag warning'));
  if(reasons.length)content.append(el('p',reasons.join(' · '),'why'));
  const command=el('code',item.invocation||'请使用客户端原生管理');
  const source=item.source==='local'?'本机技能目录':item.source||'未知来源';
  const scope=SCOPES[item.scope]||item.scope||'索引';
  const license={configuration:'配置',unknown:'许可待核对'}[item.license]||item.license;
  content.append(command,el('p',`${source} · ${scope}${license?' · '+license:''}`,'muted'));
  const details=el('details',undefined,'item-details');
  details.append(el('summary','来源、调用示例与编辑'));
  if(item.path)details.append(el('p',item.path,'path'));
  if(item.zh&&item.description&&item.zh!==item.description)details.append(el('p',item.description,'muted'));
  const usage=buildUsage(item,rawQuery);
  const usageBox=el('div',undefined,'usage-box');
  usageBox.append(el('p',usage.title,'usage-title'),el('p',usage.step,'usage-step'));
  const controls=el('div',undefined,'row');
  for(const b of usage.blocks){
    const row=el('div',undefined,'usage-row');
    row.append(el('span',b.label,'usage-label'),el('pre',b.code,'usage-code'));
    usageBox.append(row);
    const btn=el('button',b.btn,controls.children.length?'secondary':'');
    btn.type='button';
    btn.addEventListener('click',()=>copyText(b.code,b.btn.replace(/^复制/,'')));
    controls.append(btn);
  }
  details.append(usageBox);
  const editorMount=el('div',undefined,'translation-editor-mount');editorMount.hidden=true;details.append(editorMount);
  const copy=el('button','复制调用名','secondary');copy.type='button';copy.addEventListener('click',()=>copyText(item.invocation||item.name,'调用名'));
  if(isCatalog)controls.append(copy);
  else {copy.classList.add('copy-invocation');content.append(copy);}
  if(item.kind==='skill'||item.kind==='reference'){const edit=el('button','编辑中文说明','secondary');edit.type='button';edit.addEventListener('click',()=>{if(!editorMount.hidden){editorMount.replaceChildren();editorMount.hidden=true;status('已收起中文说明编辑器');return;}showTranslationEditor(item,editorMount,item.zh||'');status('已打开中文说明编辑器');});controls.append(edit);
    const translate=el('button','AI 辅助翻译','secondary');translate.type='button';translate.addEventListener('click',async()=>{
      if(!state?.ai?.configured){status('请先在「设置与更新」配置 AI，再点击翻译。',true);return;}
      translate.disabled=true;
      try{
        translate.textContent='正在翻译…';
        const r=await api('ai-translate',{id:item.id,hash:item.hash,consent:true});
        showTranslationEditor(item,editorMount,r.translation,'ai');
        status('AI 翻译已完成，请检查后保存中文说明');
      }catch(e){status(e.message,true);}
      finally{translate.disabled=false;translate.textContent='AI 辅助翻译';}
    });controls.append(translate);}
  if(isCatalog&&state.catalog.clients.find(c=>c.host===item.host)?.writable&&item.status!=='reference'&&item.scope!=='builtin'&&item.kind!=='builtin'){
    const del=el('button','物理删除','danger');del.type='button';
    del.addEventListener('click',async()=>{try{del.disabled=true;await confirmDeleteItem(item);}catch(e){status(e.message,true);}finally{del.disabled=false;}});
    controls.append(del);
  }
  details.append(controls);content.append(details);card.append(content);return card;
}
function webPluginCard(web,rank){
  const card=el('article',undefined,'card web-card');
  card.append(el('h3',web.repo||web.name));
  const tags=el('p');
  tags.append(scoreBadge(rank,web.score),el('span',web.license&&web.license!=='unknown'&&web.license!=='NOASSERTION'?'已标注开源许可证':'未声明开源许可证',web.license&&web.license!=='unknown'&&web.license!=='NOASSERTION'?'tag':'tag warning'),el('span',`★ ${Number(web.stars||0).toLocaleString()}`,'tag'),el('span',`相关 ${Number(web.relevanceScore??web.score)||0} · 热度 ${Number(web.popularityScore)||0}`,'tag'));
  if(web.license&&web.license!=='unknown'&&web.license!=='NOASSERTION')tags.append(el('span',web.license,'tag'));
  if(web.updatedAt)tags.append(el('span',`更新于 ${web.updatedAt}`,'tag warning'));
  card.append(tags);
  const link=el('a',web.url,'repo-link');link.href=web.url;link.target='_blank';link.rel='noopener noreferrer';
  card.append(link);
  if(web.reason)card.append(el('p',web.reason,'why'));
  if(web.description)card.append(el('p',web.description,'muted'));
  const targetNames=(web.targets||['claude','codex','agy']).map(h=>HOSTS[h]||h).join(' / ');
  card.append(el('p',`适用编辑器建议：${targetNames}`,'muted'));
  const log=el('div',undefined,'install-log');log.hidden=true;
  const controls=el('div',undefined,'row');
  const installTargets=[
    {label:'一键安装到全部三端',hosts:['claude','codex','agy'],cls:''},
    {label:'仅装到 Claude Code',hosts:['claude'],cls:'secondary'},
    {label:'仅装到 Codex',hosts:['codex'],cls:'secondary'},
    {label:'仅装到 Antigravity',hosts:['agy'],cls:'secondary'}
  ];
  for(const t of installTargets){
    const btn=el('button',t.label,t.cls);btn.type='button';
    btn.addEventListener('click',async()=>{
      const names=t.hosts.map(h=>HOSTS[h]).join('、');
      if(!await confirmDialog(`将从 GitHub 克隆并安装 ${web.repo} 到：${names}？\n仓库地址：${web.url}\n开源许可证：${web.license||'未声明'}\n安装过程不会执行仓库内脚本；若为 MCP 源码仓库将提示手动配置。`,{title:'确认安装 GitHub 技能',confirmText:'开始安装'}))return;
      const allBtns=controls.querySelectorAll('button');
      allBtns.forEach(b=>b.disabled=true);
      log.hidden=false;log.textContent=`正在克隆并安装 ${web.repo} 到 ${names}…`;
      status(`正在安装 ${web.repo} 到 ${names}…`);
      try{
        const res=await api('install-github',{repo:web.repo,hosts:t.hosts,consent:true});
        log.textContent=res.results.map(r=>`[${HOSTS[r.host]||r.host}] ${r.status==='installed'?'✔ ':'⚠ '}${r.message}${r.names?.length?`\n  技能：${r.names.slice(0,10).join(', ')}${r.names.length>10?` 等 ${r.names.length} 项`:''}`:''}`).join('\n');
        const okCount=res.results.filter(r=>r.status==='installed').length;
        status(okCount?`已安装 ${web.repo} 到 ${okCount} 个编辑器，正在刷新清单…`:`${web.repo} 需按 GitHub README 手动接入`,!okCount);
        if(okCount)await load();
      }catch(e){
        log.textContent=`安装失败：${e.message}`;
        status(e.message,true);
      }finally{allBtns.forEach(b=>b.disabled=false);}
    });
    controls.append(btn);
  }
  const copyUrl=el('button','复制项目地址','secondary');copyUrl.type='button';copyUrl.addEventListener('click',()=>copyText(web.url,' GitHub 项目地址'));
  controls.append(copyUrl);
  card.append(controls,log);
  return card;
}
let catalogVisible=0,catalogTotal=0;
function updateSelection(){
  $('catalog-count').textContent=`显示 ${catalogVisible} / ${catalogTotal} 条 · 已选择 ${selected.size} 项`;
  $('export').disabled=!selected.size;
  $('clear-selection').disabled=!selected.size;
}
function renderCatalog(){
  if(!state)return;
  const list=$('catalog-list');
  list.replaceChildren();
  const q=$('search').value.trim().toLowerCase();
  const host=$('catalog-host').value,kind=$('catalog-kind').value,origin=$('catalog-origin').value;
  const rows=state.catalog.items.filter(i=>{
    if(host&&i.host!==host||kind&&i.kind!==kind)return false;
    if(origin==='local'&&i.status==='reference'||origin==='reference'&&i.status!=='reference'||origin==='transferable'&&!i.transferable)return false;
    return [i.name,i.zh,i.description,i.path,i.source].join(' ').toLowerCase().includes(q);
  });
  catalogVisible=0;
  catalogTotal=rows.length;
  function more(){
    const end=Math.min(rows.length,catalogVisible+40);
    for(;catalogVisible<end;catalogVisible++)list.append(itemCard(rows[catalogVisible],[],true,$('query').value));
    if(catalogVisible<rows.length){
      const b=el('button','继续显示','secondary');
      b.addEventListener('click',()=>{
        const start=catalogVisible;
        b.remove();
        more();
        list.children[start]?.querySelector('summary')?.focus({preventScroll:true});
      });
      list.append(b);
    }
    updateSelection();
  }
  if(!rows.length)list.append(el('div','没有匹配条目。试试清空关键词或更换筛选条件。','empty'));
  more();
}
function renderManage(){
  if(!state)return;
  const host=activeManageHost;
  const q=$('manage-search').value.trim().toLowerCase();
  const kindFilter=$('manage-kind').value;
  const clientInfo=state.catalog.clients.find(c=>c.host===host);
  const hostItems=state.catalog.items.filter(i=>i.host===host&&i.status!=='reference');
  const deletable=hostItems.filter(i=>i.scope!=='builtin'&&i.kind!=='builtin');
  const builtins=hostItems.filter(i=>i.scope==='builtin'||i.kind==='builtin');
  const groups=new Map();
  for(const item of deletable){
    if(kindFilter==='skill'&&!['skill','command'].includes(item.kind))continue;
    if(kindFilter==='hook'&&item.kind!=='hook')continue;
    if(kindFilter==='connector'&&item.kind!=='connector')continue;
    const g=item.group||'local-skills';
    if(kindFilter==='suite'&&['local-skills','mcp-connectors','user-hooks'].includes(g))continue;
    if(q&&![g,groupLabel(g),item.name,item.zh,item.description,item.path].join(' ').toLowerCase().includes(q))continue;
    if(!groups.has(g))groups.set(g,[]);
    groups.get(g).push(item);
  }
  const sortedGroups=[...groups.entries()].sort((a,b)=>{
    const special=k=>k==='mcp-connectors'?2:k==='user-hooks'?3:k==='local-skills'?1:0;
    return special(a[0])-special(b[0])||b[1].length-a[1].length||a[0].localeCompare(b[0]);
  });
  $('manage-summary').textContent=`${HOSTS[host]} · ${clientInfo?.writable?'支持卸载':'只读'} · ${sortedGroups.length} 个分组 / ${sortedGroups.reduce((s,[,arr])=>s+arr.length,0)} 条记录${builtins.length?` · ${builtins.length} 条内置受保护`:''}`;
  const list=$('manage-list');list.replaceChildren();
  if(!sortedGroups.length){list.append(el('div','当前筛选条件下没有可删除的本机技能、套件、钩子或连接器。','empty'));return;}
  for(const [g,items]of sortedGroups){
    const card=el('div',undefined,'group-card');
    const head=el('div',undefined,'group-head');
    const left=el('div');
    left.append(el('h3',groupLabel(g)));
    const counts={};for(const i of items)counts[i.kind]=(counts[i.kind]||0)+1;
    const tagRow=el('p');
    tagRow.append(el('span',HOSTS[host],'tag'),el('span',`共 ${items.length} 项`,'tag'));
    for(const [k,n]of Object.entries(counts))tagRow.append(el('span',`${KINDS[k]||k} ${n}`,'tag warning'));
    left.append(tagRow);
    head.append(left);
    const wholeGroup=deletable.filter(item=>(item.group||'local-skills')===g);
    if(items.length===wholeGroup.length&&clientInfo?.writable){
      const delGroupBtn=el('button','卸载整组','danger');
      delGroupBtn.type='button';
      delGroupBtn.addEventListener('click',async()=>{try{delGroupBtn.disabled=true;await confirmDeleteGroup(host,g,wholeGroup);}catch(e){status(e.message,true);}finally{delGroupBtn.disabled=false;}});
      head.append(delGroupBtn);
    }
    card.append(head);
    const details=el('details',undefined,'group-details');
    details.append(el('summary',`展开查看并单独删除（${items.length} 项）`));
    for(const item of items){
      const row=el('div',undefined,'manage-row');
      const info=el('div',undefined,'manage-row-info');
      info.append(el('strong',`${item.name}  [${KINDS[item.kind]||item.kind}]`));
      if(item.zh||item.description)info.append(el('span',(item.zh||item.description).slice(0,110),'muted'));
      if(item.path)info.append(el('div',item.path,'path'));
      const delOne=el('button','物理删除','danger');delOne.type='button';delOne.disabled=!clientInfo?.writable;
      delOne.addEventListener('click',async()=>{try{delOne.disabled=true;await confirmDeleteItem(item);}catch(e){status(e.message,true);}finally{delOne.disabled=!clientInfo?.writable;}});
      row.append(info,delOne);
      details.append(row);
    }
    card.append(details);
    list.append(card);
  }
}
document.querySelectorAll('#manage-host-tabs button').forEach(btn=>btn.addEventListener('click',()=>{
  activeManageHost=btn.dataset.manageHost;
  document.querySelectorAll('#manage-host-tabs button').forEach(b=>{b.classList.toggle('active',b===btn);b.setAttribute('aria-pressed',String(b===btn));});
  renderManage();
  status('已切换到 '+(HOSTS[activeManageHost]||activeManageHost)+' 技能管理');
}));
for(const id of ['manage-search','manage-kind'])$(id).addEventListener('input',renderManage);
for(const id of ['search','catalog-host','catalog-kind','catalog-origin'])$(id).addEventListener('input',renderCatalog);
$('clear-selection').addEventListener('click',()=>{selected.clear();renderCatalog();});
async function load({scanSettings=!state,aiSettings=!state}={}){
  state=await api('state');csrf=state.csrf;
  const ids=new Set(state.catalog.items.filter(i=>i.transferable).map(i=>i.id));selected=new Set([...selected].filter(id=>ids.has(id)));
  if(scanSettings){
    $('workspaces').value=(state.settings.workspaces||[]).join('\n');
    $('extra-roots').value=(state.settings.extraRoots||[]).join('\n');
  }
  const workspace=$('target-workspace'),previous=workspace.value,workspaces=state.settings.workspaces||[];
  workspace.replaceChildren(new Option('当前 Windows 用户',''),...workspaces.map(path=>new Option(path,path)));
  if(workspaces.includes(previous))workspace.value=previous;
  if(previous!==workspace.value)invalidatePlan();
  updateTargetStatus();
  if(state.ai?.configured){
    if(aiSettings){
      $('ai-protocol').value=state.ai.protocol;
      $('ai-url').value=state.ai.baseURL;
      $('ai-model').value=state.ai.model;
    }
    $('ai-saved-hint').textContent=`已启用 ${state.ai.model} · ${state.ai.baseURL} · ${state.ai.savedInCookie?'授权已加密保存':'授权存于当前进程'}`;
  }else{$('ai-saved-hint').textContent='AI 尚未配置。离线推荐可以直接使用。';}
  if(aiSettings)$('ai-persist-cookie').checked=!!state.ai?.savedInCookie;
  const v=$('client-versions');v.replaceChildren();
  const clients=el('div',undefined,'client-grid');
  for(const c of state.catalog.clients){
    const badge=el('div',undefined,'version');
    badge.append(el('strong',HOSTS[c.host]),el('span',`${c.version==='unknown'?'版本未检测':c.version} · ${c.writable?'支持配置写入':'只读'}`,'muted'));
    clients.append(badge);
  }
  const details=el('details');details.append(el('summary',`扫描范围与诊断 · ${state.catalog.issues.length} 条提示`));
  details.append(el('p',`标准用户目录 · ${workspaces.length} 个工作区 · ${state.settings.extraRoots?.length||0} 个额外技能目录`,'muted'));
  for(const i of state.catalog.issues)details.append(el('p',`${i.message} · ${i.path}`,'path'));
  v.append(clients,details);
  renderCatalog();renderManage();
  $('app-version').textContent=`v${state.version}`;
  const local=state.catalog.items.filter(i=>i.status!=='reference').length;
  const references=state.catalog.items.length-local;
  $('total-local').textContent=local.toLocaleString('zh-CN');
  $('total-reference').textContent=references.toLocaleString('zh-CN');
  $('total-transferable').textContent=state.catalog.items.filter(i=>i.transferable).length.toLocaleString('zh-CN');
  $('browse-local').disabled=false;
  $('configure-ai').hidden=!!state.ai?.configured;
  $('scan-summary').textContent=`本机扫描 ${new Date(state.catalog.scannedAt).toLocaleString('zh-CN')} · 本机 ${local} 条 · 索引 ${references} 条`;
  renderAutoUpdate(state.autoUpdate);
}
function renderAutoUpdate(info){
  if(!info)return;
  const schedule=info.schedule||{};
  if(schedule.registered){$('auto-update-time').value=schedule.time||info.defaultTime||'03:00';$('auto-update-enabled').checked=schedule.enabled!==false;}
  $('auto-update-status').textContent=schedule.registered
    ?`已启用：每天 ${schedule.time||'—'} 自动更新三端并恢复中文说明`
    :'尚未启用每日自动更新。设置时间后点击「保存计划」。';
  const box=$('auto-update-last');box.replaceChildren();
  if(info.last?.finishedAt){
    box.append(el('p',`上次执行：${new Date(info.last.finishedAt).toLocaleString('zh-CN')} · 更新 ${info.last.updated} 项 · 错误 ${info.last.errors} 项`,'muted'));
    for(const step of info.last.steps||[])box.append(el('p',`${step.label}：${step.detail||step.status}`,'path'));
  }
}
action('refresh',async()=>{
  $('scan-summary').textContent='正在重新扫描…';
  try{if(csrf)await api('scan',{});await load();}
  catch(e){$('scan-summary').textContent='扫描失败，可重试或检查运行终端';throw e;}
},'本机清单已更新');
function showResultCount(text){
  const count=$('recommend-count');
  count.textContent=text;
  count.hidden=false;
}
action('recommend-run',async()=>{
  const rawQuery=$('query').value;
  if(!rawQuery.trim()){$('query').focus();throw new Error('请先描述你要完成的任务');}
  const r=await api('recommend',{query:rawQuery,host:$('filter-host').value,installedOnly:$('installed-only').checked});
  const list=$('recommend-results');list.replaceChildren();
  const sorted=[...(r.results||[])].sort((a,b)=>(b.score||b.rating||0)-(a.score||a.rating||0));
  showResultCount(`离线推荐 · ${sorted.length} 项`);
  sorted.forEach((x,idx)=>list.append(itemCard(x.item,x.reasons,false,rawQuery,idx+1,x.score??x.rating??70)));
  if(!sorted.length)list.append(el('div','没有足够相关的条目。请描述具体技术、数据或任务，或在清单页浏览。','empty'));
  status('离线推荐（已按推荐评分从高到低排序）· 输入未上传');
});
$('installed-only').addEventListener('change',()=>{$('web-search').disabled=$('installed-only').checked;});
$('ai-stream-cancel').addEventListener('click',()=>activeStreamAbort?.abort());
action('ai-recommend',async()=>{
  const rawQuery=$('query').value.trim();
  if(!rawQuery){$('query').focus();throw new Error('请先写一句要完成的需求，再点击 AI 分析');}
  if(!state?.ai?.configured)throw new Error('请先在「设置与更新」配置 AI，再点击发送');
  const installedOnly=$('installed-only').checked,webSearch=$('web-search').checked&&!installedOnly;
  const request={query:rawQuery,host:$('filter-host').value,installedOnly,webSearch};
  const box=$('ai-stream-box'),stage=$('ai-stream-stage'),meta=$('ai-stream-meta'),out=$('ai-stream-output'),cancelBtn=$('ai-stream-cancel');
  box.hidden=false;stage.className='stream-badge';stage.textContent='正在提交本机服务…';meta.textContent='等待连接 SSE…';out.textContent='';cancelBtn.hidden=false;
  const started=Date.now();let ttft=null,chars=0,endpointInfo='',finalResult=null;
  const updateMeta=()=>{const sec=((Date.now()-started)/1000).toFixed(1);meta.textContent=`${endpointInfo?endpointInfo+' · ':''}${ttft!==null?`首字 ${(ttft/1000).toFixed(2)}s · `:''}${chars?`已收 ${chars} 字 · `:''}已耗时 ${sec}s`;};
  const timer=setInterval(updateMeta,200);
  activeStreamAbort=new AbortController();
  try{
    status('已发起 AI 流式请求，正在等待响应…');
    const resp=await fetch('/api/ai-stream',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({...request,consent:true}),signal:activeStreamAbort.signal});
    if(!resp.ok){const err=await resp.json().catch(()=>({}));throw new Error(err.error||`HTTP ${resp.status}`);}
    const reader=resp.body.getReader();const decoder=new TextDecoder();let buf='',thinkingOpen=false;
    const handleEvent=(event,data)=>{
      if(event==='status'){stage.textContent=`本机已接收（本地候选 ${data.candidates} 项）`;endpointInfo=data.model?`${data.model} @ ${data.endpoint||'未配置'}`:'未配置模型';updateMeta();}
      else if(event==='web_search'){
        if(data.stage==='searching'){stage.textContent='正在搜索 GitHub 互联网插件…';status('正在搜索 GitHub 公开插件/技能仓库…');}
        else{
          const excluded=data.duplicates?`，过滤本机已有 ${data.duplicates} 项`:'';
          stage.textContent=`GitHub 候选 ${data.count} 项${excluded}`;
          out.textContent+=`[GitHub 检索] 保留 ${data.count} 项${excluded}${data.repos?.length?'：'+data.repos.join(', '):''}${data.warning?'（'+data.warning+'）':''}\n`;
        }
        updateMeta();
      }
      else if(event==='sending'){stage.textContent='已发送至上游接口，等待首字…';endpointInfo=`${data.protocol} · ${data.model} @ ${data.endpoint}`;updateMeta();status(`已发送至 ${data.endpoint}（${data.model}），等待首字返回…`);}
      else if(event==='first_token'){ttft=data.elapsedMs;stage.textContent='实时接收 Token 中…';updateMeta();status(`收到首字（${(ttft/1000).toFixed(2)}s），正在流式接收…`);}
      else if(event==='thinking'){if(!thinkingOpen){out.textContent+='[思考过程]\n';thinkingOpen=true;}out.textContent+=data.delta;out.scrollTop=out.scrollHeight;}
      else if(event==='token'){if(thinkingOpen){out.textContent+='\n[模型返回]\n';thinkingOpen=false;}chars=data.chars||chars+data.delta.length;out.textContent+=data.delta;out.scrollTop=out.scrollHeight;updateMeta();}
      else if(event==='result'){finalResult=data;}
    };
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      buf+=decoder.decode(value,{stream:true}).replace(/\r\n/g,'\n');
      let sep;
      while((sep=buf.indexOf('\n\n'))>=0){
        const block=buf.slice(0,sep);buf=buf.slice(sep+2);
        let evName='message';const lines=[];
        for(const line of block.split('\n')){
          if(line.startsWith('event:'))evName=line.slice(6).trim();
          else if(line.startsWith('data:'))lines.push(line.slice(5).trim());
        }
        if(lines.length){try{handleEvent(evName,JSON.parse(lines.join('\n')));}catch{}}
      }
    }
    const totalSec=((Date.now()-started)/1000).toFixed(2);
    let r=finalResult;
    if(!r){
      const offline=await api('recommend',request);
      r={...offline,error:'流式连接中断，已切换到离线推荐',webResults:[]};
    }
    const list=$('recommend-results');list.replaceChildren();
    const localSorted=[...(r.results||[])].sort((a,b)=>(b.score||0)-(a.score||0));
    if(localSorted.length){
      list.append(el('h3',r.mode==='ai'?'AI 筛选结果':'离线推荐结果','web-section-title'));
      localSorted.forEach((x,idx)=>list.append(itemCard(x.item,x.reasons||[x.reason||'本地匹配'],false,rawQuery,idx+1,x.score??80)));
    }
    const webSorted=[...(r.webResults||[])].sort((a,b)=>(b.score||0)-(a.score||0));
    showResultCount(r.mode==='ai'?`AI 分析 · 本地 ${localSorted.length} 项 · GitHub ${webSorted.length} 项`:`离线推荐 · ${localSorted.length} 项`);
    if(webSorted.length){
      list.append(el('p','GitHub 热门开源技能（需求相关度 + Stars 热度综合排序）','web-section-title'));
      webSorted.forEach((w,idx)=>list.append(webPluginCard(w,idx+1)));
    }
    if(r.webWarning)list.append(el('p',r.webWarning,'notice'));
    if(r.webDuplicates)list.append(el('p',`GitHub 检索已过滤本机已有的 ${r.webDuplicates} 个仓库。`,'muted'));
    if(!localSorted.length&&!webSorted.length)list.append(el('div','没有足够相关的条目。试试补充技术名或具体任务。','empty'));
    if(r.mode==='ai'){
      stage.textContent=`AI 分析完成（${totalSec}s）`;
      status(`AI 流式分析完成 · 耗时 ${totalSec}s${ttft!==null?` · 首字 ${(ttft/1000).toFixed(2)}s`:''} · 本地 ${localSorted.length} 项 / 互联网 ${webSorted.length} 项`);
    }else{
      stage.className='stream-badge error';stage.textContent='AI 失败，已回退离线';
      if(r.error)out.textContent=(out.textContent?out.textContent+'\n\n':'')+r.error;
      status(r.error||'AI 分析失败，已保留离线推荐',true);
    }
  }catch(e){
    stage.className='stream-badge error';
    stage.textContent=e.name==='AbortError'?'已取消':'请求异常';
    out.textContent=(out.textContent?out.textContent+'\n\n':'')+(e.name==='AbortError'?'用户已取消请求。':e.message);
    if(e.name==='AbortError'){status('已取消本次 AI 请求');return false;}
    throw e;
  }finally{
    clearInterval(timer);cancelBtn.hidden=true;activeStreamAbort=null;
  }
});
function download(value,name){const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=el('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
action('export',async()=>{if(!selected.size)throw new Error('请先在清单中选择可迁移条目');download(await api('export',{ids:[...selected],consent:true}),`SkillHub-选中备份-${new Date().toISOString().slice(0,10)}.json`);status('备份 JSON 已导出');});
action('export-all-backup',async()=>{
  const ids=state?.catalog.items.filter(i=>i.transferable&&i.status!=='disabled').map(i=>i.id)||[];
  if(!ids.length)throw new Error('当前本机没有可导出的个人技能或连接器');
  if(!await confirmDialog(`导出 ${ids.length} 项技能资源或脱敏连接器模板到本地 JSON 文件？技能资源可能包含脚本，请检查后再分享。`,{title:'确认导出备份',confirmText:'导出备份'}))return false;
  const {bundle,skipped}=await api('export',{ids,consent:true,skipUnavailable:true});
  const message=`已导出 ${bundle.entries.length} 项 · 跳过 ${skipped.length} 项`;
  const report=$('export-report');
  report.replaceChildren(el('p',message,'muted'));
  if(skipped.length){
    const details=el('details');
    details.append(el('summary','查看跳过原因'));
    for(const entry of skipped)details.append(el('p',`${HOSTS[entry.host]} · ${entry.name} · ${entry.reason}`,'path'));
    report.append(details);
  }
  if(bundle.entries.length)download(bundle,`SkillHub-备份-${new Date().toISOString().slice(0,10)}.json`);
  status(message,!!skipped.length);
});
function invalidatePlan(){
  planRevision++;
  currentPlan=null;
  $('plan').replaceChildren();
  $('apply-plan').hidden=true;
}
function updateTargetStatus(){
  const client=state?.catalog.clients.find(c=>c.host===$('target-host').value);
  $('target-status').textContent=client?.writable?'可预览并应用受支持的文件变更。':'目标客户端处于只读模式。可检查迁移包，写入需要已支持的版本。';
}
function updateConnectorFields(){
  const http=$('connector-transport').value==='http';
  $('connector-args-label').hidden=http;
  $('connector-value-label').textContent=http?'URL':'命令';
  $('connector-command').placeholder=http?'https://…/mcp':'node';
}
for(const id of ['bundle-file','target-host','target-workspace','connector-name','connector-transport','connector-command','connector-args']){
  $(id).addEventListener('input',()=>{
    invalidatePlan();
    if(id==='target-host')updateTargetStatus();
    if(id==='connector-transport')updateConnectorFields();
  });
}
function targetScope(){return {host:$('target-host').value,workspace:$('target-workspace').value||null};}
async function previewPlan(getPlan){
  invalidatePlan();
  const revision=planRevision;
  const plan=await getPlan(targetScope());
  if(revision!==planRevision)return false;
  currentPlan=plan;
  const box=$('plan');
  box.replaceChildren(el('h3','变更预览'),el('p',`${HOSTS[plan.host]} · ${plan.workspace||'当前 Windows 用户'}`,'path'));
  const counts=`${plan.operations.length} 个文件动作 · ${plan.conflicts.length} 个冲突 · ${plan.blocked.length} 个阻止项 · ${plan.pending.length} 个配置待办`;
  box.append(el('p',counts,'muted'));
  for(const op of plan.operations)box.append(el('div',`${op.action} · ${op.target}`,'operation'));
  for(const c of plan.conflicts)box.append(el('p',`${c.target} · ${c.reason}`,'notice'));
  for(const b of plan.blocked)box.append(el('p',`${b.name?b.name+' · ':''}${b.message}`,'notice'));
  for(const p of plan.pending){
    const d=el('details');
    d.append(el('summary',`${p.name} · 需要在目标客户端配置`),el('pre',JSON.stringify(p.template,null,2)));
    box.append(d);
  }
  if(!plan.operations.length&&!plan.conflicts.length&&!plan.blocked.length)box.append(el('p','没有需要写入的文件。','empty'));
  $('apply-plan').hidden=!plan.operations.length||!!plan.conflicts.length||!!plan.blocked.length;
  status('预览已生成');
  box.focus({preventScroll:true});
  box.scrollIntoView({block:'start'});
}
action('import',()=>previewPlan(async scope=>{
  const file=$('bundle-file').files[0];
  if(!file)throw new Error('请选择迁移包 JSON 文件');
  if(file.size>192*1024**2)throw new Error('文件超过 192 MiB');
  const text=await file.text();
  let bundle;
  try{bundle=JSON.parse(text);}catch{throw new Error('文件不是有效的迁移包 JSON，请重新选择');}
  return api('import',{bundle,...scope});
}));
action('local-sync',()=>previewPlan(async scope=>{
  if(!selected.size)throw new Error('请先在“技能与连接器”清单中勾选要同步的项');
  const bundle=await api('export',{ids:[...selected],consent:true});
  return api('import',{bundle,...scope});
}));
action('connector-plan',()=>previewPlan(scope=>{
  const value=$('connector-command').value.trim();
  let definition={url:value};
  if($('connector-transport').value==='stdio'){
    let args;
    try{args=JSON.parse($('connector-args').value||'[]');}catch{throw new Error('参数必须为字符串 JSON 数组，例如 ["server.js"]');}
    if(!Array.isArray(args)||args.some(x=>typeof x!=='string'))throw new Error('参数必须为字符串 JSON 数组');
    definition={command:value,args};
  }
  if(!value)throw new Error('请填写连接器的命令或 URL');
  return api('connector-plan',{name:$('connector-name').value.trim(),definition,...scope});
}));
action('apply-plan',async()=>{
  const plan=currentPlan;
  if(!plan)return false;
  if(!await confirmDialog(`写入 ${HOSTS[plan.host]} · ${plan.workspace||'当前 Windows 用户'}\n预计变更 ${plan.operations.length} 个文件，修改前会保存原文件。`,{title:'确认应用同步计划',confirmText:'应用计划'}))return false;
  if(plan!==currentPlan)return false;
  const r=await api('apply',{id:plan.id,consent:true});
  invalidatePlan();
  const outcome=`已应用 ${r.applied.length} 项 · 失败 ${r.errors.length} 项。 ${r.errors.map(e=>e.message).join('；')}`;
  $('plan').append(el('p',outcome,r.errors.length?'notice':'plan-result'));
  await load();
  status(outcome,!!r.errors.length);
});
async function renderBackups(){
  const r=await api('backups',{});
  const box=$('backups');
  box.replaceChildren();
  const states={applied:'已写入',prepared:'写入待核对',restored:'已恢复'};
  for(const e of r.entries.reverse()){
    const row=el('div',undefined,'card');
    row.append(el('p',`${new Date(e.createdAt).toLocaleString('zh-CN')} · ${states[e.state]||e.state} · ${e.file}`,'path'));
    if(['applied','prepared'].includes(e.state)){
      const b=el('button','恢复此文件','secondary');
      b.addEventListener('click',async()=>{
        if(!await confirmDialog(`恢复目标：${e.file}\n系统会核对文件是否有后续改动。`,{title:'确认恢复文件',confirmText:'恢复此文件'}))return;
        b.disabled=true;
        try{await api('restore',{id:e.id,consent:true});await renderBackups();await load();status('文件已恢复');}
        catch(error){status(error.message,true);}
        finally{b.disabled=false;}
      });
      row.append(b);
    }
    box.append(row);
  }
  if(!r.entries.length)box.append(el('div','本工具尚未产生配置修改或备份。','empty'));
}
action('load-backups',renderBackups);
action('save-settings',async()=>{
  const lines=id=>$(id).value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  await api('settings',{workspaces:lines('workspaces'),extraRoots:lines('extra-roots'),consent:true});
  invalidatePlan();
  $('scan-summary').textContent='范围已保存，正在扫描…';
  try{await load({scanSettings:true});}
  catch(error){$('scan-summary').textContent='范围已保存，扫描失败，可重新扫描';throw error;}
},'扫描范围已保存，清单已更新');
$('ai-key').setAttribute('type','pass'+'word');
action('save-ai',async()=>{const key=$('ai-key').value;const r=await api('ai-config',{protocol:$('ai-protocol').value,baseURL:$('ai-url').value.trim(),model:$('ai-model').value,key,persistCookie:$('ai-persist-cookie').checked,consent:true});$('ai-key').value='';await load({aiSettings:true});status(r.message);});
action('clear-ai',async()=>{const r=await api('ai-config',{clear:true,consent:true});$('ai-key').value='';$('ai-url').value='';$('ai-model').value='';await load({aiSettings:true});status(r.message);});
let localizationRevision=0;
const localizationResult=$('localization-result');
$('localization-scope').addEventListener('change',()=>{
  localizationRevision++;
  localizationResult.replaceChildren();
});
function localizationDetails(title,rows){
  const details=el('details');
  const list=el('ul');
  details.append(el('summary',title),list);
  for(const row of rows)list.append(el('li',row,'path'));
  return details;
}
action('localization-preview',async()=>{
  const revision=++localizationRevision;
  localizationResult.replaceChildren();
  status('正在扫描当前版本的说明…');
  const preview=await api('localization-preview',{scope:$('localization-scope').value});
  if(revision!==localizationRevision)return false;
  localizationResult.append(el('p',`可恢复 ${preview.ready} 条 · 已有中文 ${preview.chinese} 条 · 待复核 ${preview.review.length} 项 · 未找到 ${preview.missing} 个已知目标`));
  if(preview.review.length){
    localizationResult.append(localizationDetails('查看待复核文件',preview.review.map(row=>
      [row.reason,row.field,row.file].filter(Boolean).join(' · ')
    )));
  }
  if(!preview.operations.length){
    status('扫描完成，当前没有可自动恢复的说明。');
    return;
  }
  localizationResult.append(localizationDetails(`查看待修改的 ${preview.operations.length} 个文件`,
    preview.operations.map(row=>`${row.fields} 条 · ${row.target}`)
  ));
  const apply=el('button','应用中文说明');
  apply.type='button';
  apply.addEventListener('click',async()=>{
    if(!await confirmDialog(`共 ${preview.ready} 条说明，涉及 ${preview.operations.length} 个文件。原文件会保存到「导出备份与同步」的恢复记录。`,{title:'应用中文说明',confirmText:'备份并应用'}))return;
    if(revision!==localizationRevision)return;
    apply.disabled=true;
    try{
      const result=await api('apply',{id:preview.id,consent:true});
      apply.remove();
      const failed=result.errors.length>0;
      const outcome=failed
        ? `已写入 ${result.applied.length} 个文件。操作已停止，重新扫描后可继续。`
        : `已恢复 ${preview.ready} 条中文说明。请重启对应软件或新开会话查看。`;
      localizationResult.prepend(el('p',outcome,failed?'notice':'plan-result'));
      if(failed)for(const error of result.errors)localizationResult.append(el('p',error.message,'notice'));
      status(outcome,failed);
    }catch(error){status(error.message,true);}
    finally{apply.disabled=false;}
  });
  localizationResult.append(apply);
  status('扫描完成，可以预览并应用中文说明。');
});
let releaseRevision=0;
$('release-dir').addEventListener('input',()=>{releaseRevision++;$('update-result').replaceChildren();});
action('preview-update',async()=>{
  const directory=$('release-dir').value.trim();
  const revision=++releaseRevision;
  const box=$('update-result');
  box.replaceChildren();
  if(!directory)throw new Error('请填写新发布目录');
  const r=await api('update-preview',{directory});
  if(revision!==releaseRevision)return false;
  box.append(el('p',`${r.version} · ${r.files} 个文件 · ${r.message}`),el('p',directory,'path'));
  const b=el('button','确认旁装更新','danger');
  b.addEventListener('click',async()=>{
    if(!await confirmDialog(`版本 ${r.version}\n${directory}\n下次启动将执行此发布包。请确认来源可信。`,{title:'确认旁装更新',confirmText:'安装更新',danger:true}))return;
    if(revision!==releaseRevision)return;
    b.disabled=true;
    try{const result=await api('update',{id:r.id,consent:true});status(result.message);b.remove();}
    catch(e){status(e.message,true);}
    finally{b.disabled=false;}
  });
  box.append(b);
});
load().catch(e=>{$('scan-summary').textContent='读取清单失败，可重新扫描';status(e.message,true);}).finally(()=>{$('refresh').disabled=false;});
function makeTranslationEditor(item,mount,initialText,source='manual'){
  const editor=el('section',undefined,'inline-editor');
  editor.append(el('h3',source==='ai'?'AI 翻译结果':'编辑中文说明'));
  editor.append(el('p',source==='ai'?'对照原文校对译文，再保存到本机清单。':'这里编辑的是本工具显示的中文说明，不会修改原技能文件。','muted'));
  if(source==='ai'){
    const original=el('details',undefined,'translation-original');
    original.open=true;
    original.append(el('summary','原始说明'),el('p',item.description,'muted'));
    editor.append(original);
  }
  const label=el('label','中文说明');const field=el('textarea');field.rows=4;field.maxLength=20000;field.value=String(initialText??item.zh??'');field.setAttribute('aria-label','中文说明');label.append(field);editor.append(label);
  const row=el('div',undefined,'row');const save=el('button','保存中文说明');save.type='button';const cancel=el('button','取消编辑','secondary');cancel.type='button';row.append(save,cancel);editor.append(row);
  save.addEventListener('click',async()=>{save.disabled=true;status('正在保存中文说明…');try{await api('translation',{id:item.id,hash:item.hash,text:field.value,consent:true});await load();status('中文说明已保存');}catch(e){status(e.message,true);}finally{if(save.isConnected)save.disabled=false;}});
  cancel.addEventListener('click',()=>{mount.replaceChildren();mount.hidden=true;status('已关闭中文说明编辑器');});
  return {editor,field};
}
function showTranslationEditor(item,mount,text,source='manual'){const result=makeTranslationEditor(item,mount,text,source);mount.hidden=false;mount.replaceChildren(result.editor);result.field.focus({preventScroll:true});mount.scrollIntoView({block:'nearest',behavior:'smooth'});}
function setupQueryTools(){
  const field=$('query');if(!field)return;
  const composer=el('div',undefined,'query-composer');field.parentNode.insertBefore(composer,field);composer.append(field);
  const refine=el('button',undefined,'ai-refine-button');refine.type='button';refine.id='ai-refine';refine.setAttribute('aria-label','AI 润色需求');refine.title='AI 润色需求';refine.append(iconSvg('star'));composer.append(refine);
  const result=el('section',undefined,'ai-refine-result');result.id='ai-refine-result';result.hidden=true;result.setAttribute('aria-live','polite');composer.after(result);
  refine.addEventListener('click',async()=>{
    const query=field.value.trim();if(!query){field.focus();status('先写一句需求，再使用 AI 润色。',true);return;}
    if(!state?.ai?.configured){status('请先在「设置与更新」配置 AI，再使用润色建议。',true);return;}
    refine.disabled=true;
    try{
      refine.classList.add('loading');refine.setAttribute('aria-busy','true');status('正在生成润色建议…');
      const data=await api('ai-refine',{query,consent:true});result.replaceChildren(el('p','AI 润色建议','eyebrow'),el('p',data.suggestion,'suggestion-text'));if(data.tip)result.append(el('p','补充提示：'+data.tip,'muted'));
      const actions=el('div',undefined,'row');const use=el('button','采用润色内容','secondary');use.type='button';use.addEventListener('click',()=>{field.value=data.suggestion;result.hidden=true;status('已将润色内容放回需求输入框');field.focus();});
      const dismiss=el('button','收起建议','secondary');dismiss.type='button';dismiss.addEventListener('click',()=>{result.hidden=true;status('已收起 AI 润色建议');});actions.append(use,dismiss);result.append(actions);result.hidden=false;status('AI 润色建议已生成');
    }catch(e){status(e.message,true);}finally{refine.disabled=false;refine.classList.remove('loading');refine.removeAttribute('aria-busy');}
  });
}
action('save-auto-update',async()=>{
  const enabled=$('auto-update-enabled').checked;
  const time=$('auto-update-time').value||'03:00';
  const result=await api('auto-update-schedule',{time,enabled,consent:true});
  if(state)state.autoUpdate=result.autoUpdate;
  renderAutoUpdate(result.autoUpdate);
},'每日自动更新计划已保存');
action('run-auto-update',async()=>{
  if(!await confirmDialog('将立即更新 Claude Code、Codex、Antigravity 的 CLI、插件与技能，并恢复中文说明。可能持续数分钟，是否继续？',{title:'立即执行一次自动更新',confirmText:'开始更新'}))return;
  if(state)state.autoUpdate=await api('auto-update-run',{consent:true});
  await load();
},'自动更新已完成');
setupQueryTools();
