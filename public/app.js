const $=id=>document.getElementById(id);
let state,csrf,selected=new Set(),currentPlan,activeStreamAbort=null,activeManageHost='claude';
const HOSTS={claude:'Claude Code',codex:'Codex',agy:'Antigravity'};
const KINDS={skill:'技能',plugin:'插件',command:'兼容命令',builtin:'内置技能',hook:'钩子',connector:'MCP 连接器',reference:'说明索引'};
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
async function api(route,body){const r=await fetch('/api/'+route,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(data.error||'请求失败');return data;}
function action(id,fn,success){$(id).addEventListener('click',async()=>{const button=$(id);const before=statusRevision;try{button.disabled=true;const result=await fn();if(result!==false&&statusRevision===before)status(success||`${button.textContent.trim()} 已完成`);}catch(e){status(e.message,true);}finally{button.disabled=false;}});}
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
function tab(name){document.querySelectorAll('.panel').forEach(n=>n.classList.toggle('active',n.id===name));document.querySelectorAll('nav button').forEach(n=>n.classList.toggle('active',n.dataset.tab===name));}
document.querySelectorAll('nav button').forEach(n=>n.addEventListener('click',()=>{tab(n.dataset.tab);status('已切换到「'+n.textContent.trim()+'」');}));
function cleanTask(raw){return String(raw||'').replace(/\s+/g,' ').trim().slice(0,120)||'这里填写你的具体任务';}
function escDouble(text){return text.replace(/\\/g,'\\\\').replace(/"/g,'\\"');}
function groupLabel(g){return GROUP_LABELS[g]||`${g} 套件`;}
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
    const lines=[`[mcp_servers.${item.name}]`];
    if(def.url)lines.push(`url = "${def.url}"`);
    else{
      if(def.command)lines.push(`command = "${def.command}"`);
      if(Array.isArray(def.args))lines.push(`args = ${JSON.stringify(def.args)}`);
    }
    return lines.join('\n');
  }
  return JSON.stringify({mcpServers:{[item.name]:def}},null,2);
}
function buildUsage(item,rawQuery=''){
  const hostName=HOSTS[item.host]||item.host||'对应客户端';
  const task=cleanTask(rawQuery);
  const qEsc=escDouble(task);
  const blocks=[];
  let title=`${hostName} 真实用法与一键执行`;
  let step='';
  if(item.kind==='hook'){
    title=`${hostName} 钩子（Hook）触发说明`;
    step=`钩子在 ${item.hookEvent||'客户端生命周期'} 阶段自动触发（匹配：${item.hookMatchers||'*'}），无需在对话框手动输入。确认所属插件处于启用状态即可生效。`;
    const checkCmd=item.host==='claude'?(item.source&&item.source!=='settings.json'?`claude plugin details ${item.source}`:'claude plugin list'):item.host==='codex'?'codex plugin list':'agy plugin list';
    blocks.push({label:`终端验证钩子是否已加载（${hostName}）`,code:checkCmd,btn:'复制验证命令'});
    if(item.path)blocks.push({label:'钩子规则配置文件路径',code:item.path,btn:'复制路径'});
    return {title,step,blocks};
  }
  if(item.kind==='connector'){
    title=`${hostName} MCP 连接器用法`;
    const cfgPath=item.host==='claude'?'~/.claude.json':item.host==='codex'?'~/.codex/config.toml':'~/.gemini/config/mcp_config.json';
    const checkCmd=item.host==='claude'?'claude mcp list':item.host==='codex'?'codex mcp list':'agy mcp list';
    step=`打开 ${hostName} 直接在对话中调用该连接器；如需核对连接状态，在终端运行检查命令（配置位于 ${cfgPath}）。`;
    blocks.push({label:`复制到 ${hostName} 对话框回车执行`,code:`请使用 ${item.name} 连接器完成：${task}`,btn:'复制对话命令'});
    blocks.push({label:`终端检查连接器健康状态（${hostName}）`,code:checkCmd,btn:'复制检查命令'});
    const snippet=mcpSnippet(item);
    if(snippet)blocks.push({label:`脱敏配置参考（放入 ${cfgPath}，密钥/参数请按本机补齐）`,code:snippet,btn:'复制配置代码'});
    return {title,step,blocks};
  }
  if(item.kind==='plugin'){
    title=`${hostName} 插件管理用法`;
    step=`完整插件由 ${hostName} 原生加载管理，可在终端查看其包含的技能/钩子/MCP。`;
    const cmd=item.host==='claude'?`claude plugin details ${item.name}`:item.host==='codex'?'codex plugin list':'agy plugin list';
    blocks.push({label:`终端查看插件详情（${hostName}）`,code:cmd,btn:'复制终端命令'});
    return {title,step,blocks};
  }
  const isRef=item.status==='reference';
  const inv=item.invocation||item.name;
  let chatCmd='',cliCmd='';
  if(item.host==='claude'){
    const slash=inv.startsWith('/')?inv:'/'+inv;
    chatCmd=`${slash} ${task}`;
    cliCmd=`claude "${escDouble(chatCmd)}"`;
    step=isRef?'当前仅为说明索引（本机未安装）。先通过原生插件安装或“导出备份与同步”安装后，再把下方命令粘贴到 Claude Code 执行。':'方式 1：复制第一条，粘贴到 Claude Code 对话框回车；方式 2：复制第二条，在终端直接一键执行。';
  }else if(item.host==='codex'){
    const dollar=inv.startsWith('$')?inv:'$'+inv;
    chatCmd=`${dollar} ${task}`;
    cliCmd=`codex exec "${escDouble(chatCmd)}"`;
    step=isRef?'当前仅为说明索引（本机未安装）。先安装到 ~/.codex/skills 或对应插件后，再把下方命令粘贴到 Codex 执行。':'方式 1：复制第一条，粘贴到 Codex 对话框回车；方式 2：复制第二条，在终端用 codex exec 一键执行。';
  }else{
    chatCmd=`请使用 ${item.name} 技能处理：${task}`;
    cliCmd=`agy -p "请使用 ${escDouble(item.name)} 技能处理：${qEsc}"`;
    step=isRef?'当前仅为说明索引（本机未安装）。先安装到 ~/.gemini/config/plugins 后，再粘贴到 Antigravity 执行。':'方式 1：复制第一条，粘贴到 Antigravity 对话框回车；方式 2：复制第二条，在终端用 agy -p 一键执行。';
  }
  blocks.push({label:`放到 ${hostName} 对话框一键执行`,code:chatCmd,btn:'复制对话命令'});
  blocks.push({label:`终端一键执行（${hostName} CLI）`,code:cliCmd,btn:'复制终端命令'});
  return {title:isRef?`${hostName} 安装后用法（当前未安装）`:title,step,blocks};
}
async function confirmDeleteItem(item){
  const hostName=HOSTS[item.host]||item.host;
  const kindName=KINDS[item.kind]||item.kind;
  const msg=`确认从 ${hostName} 物理删除以下${kindName}？\n\n名称：${item.name}\n路径：${item.path||'配置项'}\n\n警告：技能/插件目录会直接从磁盘物理删除，不可撤销（配置类移除会自动留备份）。确定继续？`;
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
  const msg=`确认从 ${hostName} 一键物理删除整组「${label}」？\n\n将删除 ${items.length} 条记录（含该套件下的技能、命令、钩子及插件目录）：\n${sample}${items.length>8?`\n…等共 ${items.length} 项`:''}\n\n警告：物理删除磁盘文件不可撤销，建议先在“导出备份与同步”导出备份。确定继续？`;
  if(!await confirmDialog(msg,{title:'确认删除整组',confirmText:'删除整组',danger:true}))return false;
  const r=await api('delete-group',{host,group,consent:true});
  await load();
  status(`已物理删除 ${hostName} 的「${label}」（成功 ${r.deleted.length} 项${r.errors.length?`，失败 ${r.errors.length} 项：${r.errors[0].message}`:''}）`,!!r.errors.length);
  return true;
}
function itemCard(item,reasons=[],isCatalog=false,rawQuery='',rank=null,score=null){
  const card=el('article',undefined,isCatalog?'item':'card');
  if(isCatalog){const box=el('input');box.type='checkbox';box.setAttribute('aria-label','选择 '+item.name);box.checked=selected.has(item.id);box.disabled=!item.transferable;box.addEventListener('change',()=>box.checked?selected.add(item.id):selected.delete(item.id));card.append(box);}
  const content=el('div');content.append(el('h3',item.name));
  const tags=el('p');
  if(rank!==null&&score!==null)tags.append(scoreBadge(rank,score));
  tags.append(el('span',HOSTS[item.host]||item.host,'tag'),el('span',KINDS[item.kind]||item.kind||'技能','tag'),el('span',STATUS[item.status]||item.status,'tag warning'));
  content.append(tags);
  content.append(el('p',item.zh||item.description||'暂无说明'));if(!item.zh)content.append(el('span','待汉化 · 可编辑中文说明','tag warning'));if(item.translationStatus==='stale')content.append(el('span','来源已变化，译文待复核','tag warning'));
  if(reasons.length)content.append(el('p',reasons.join(' · '),'why'));
  const command=el('code',item.invocation||'请使用客户端原生管理');content.append(command,el('p',`${item.source||'未知来源'} · ${item.scope||'索引'}${item.license?' · '+item.license:''}`,'muted'));
  if(item.path)content.append(el('p',item.path,'path'));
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
  content.append(usageBox);
  const editorMount=el('div',undefined,'translation-editor-mount');editorMount.hidden=true;content.append(editorMount);
  const copy=el('button','仅复制调用名','secondary');copy.type='button';copy.addEventListener('click',()=>copyText(item.invocation||item.name,'调用名'));controls.append(copy);
  if(item.kind==='skill'||item.kind==='reference'){const edit=el('button','编辑中文说明','secondary');edit.type='button';edit.addEventListener('click',()=>{if(!editorMount.hidden){editorMount.replaceChildren();editorMount.hidden=true;status('已收起中文说明编辑器');return;}showTranslationEditor(item,editorMount,item.zh||'');status('已打开中文说明编辑器');});controls.append(edit);
    const translate=el('button','AI 辅助翻译','secondary');translate.type='button';translate.addEventListener('click',async()=>{if(!state.ai?.configured){status('请先在「设置与更新」配置 AI，再点击翻译。',true);return;}translate.disabled=true;translate.textContent='正在翻译…';status('已发送说明到已配置的 AI 接口，正在翻译…');try{const r=await api('ai-translate',{id:item.id,consent:true});showTranslationEditor(item,editorMount,r.translation,'ai');status('AI 翻译已完成；请检查后点击保存中文说明');}catch(e){status(e.message,true);}finally{translate.disabled=false;translate.textContent='AI 辅助翻译';}});controls.append(translate);}
  if(isCatalog&&item.status!=='reference'&&item.scope!=='builtin'&&item.kind!=='builtin'){
    const del=el('button','物理删除','danger');del.type='button';
    del.addEventListener('click',async()=>{try{del.disabled=true;await confirmDeleteItem(item);}catch(e){status(e.message,true);}finally{del.disabled=false;}});
    controls.append(del);
  }
  content.append(controls);card.append(content);return card;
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
function renderCatalog(){const list=$('catalog-list');list.replaceChildren();const q=$('search').value.toLowerCase();let visible=0;const rows=state.catalog.items.filter(i=>(!$('catalog-host').value||i.host===$('catalog-host').value)&&(!$('catalog-kind').value||i.kind===$('catalog-kind').value)&&[i.name,i.zh,i.description].join(' ').toLowerCase().includes(q));
  list.append(el('p',`${rows.length} 条记录；已选择 ${selected.size} 项（列表按批显示）`,'muted'));
  function more(){const end=Math.min(rows.length,visible+80);for(;visible<end;visible++)list.append(itemCard(rows[visible],[],true,$('query').value));if(visible<rows.length){const b=el('button','继续显示','secondary');b.addEventListener('click',()=>{b.remove();more();status('已继续显示 '+visible+' 条技能记录');});list.append(b);}}more();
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
  $('manage-summary').textContent=`${HOSTS[host]}（${clientInfo?.version||'unknown'} · ${clientInfo?.writable?'可物理删除':'只读不可删'}）：共 ${sortedGroups.length} 个分组 / ${sortedGroups.reduce((s,[,arr])=>s+arr.length,0)} 条可删项${builtins.length?` · ${builtins.length} 条内置受保护`:''}`;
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
    const delGroupBtn=el('button',`物理删除整组（${groupLabel(g)}）`,'danger');
    delGroupBtn.type='button';delGroupBtn.disabled=!clientInfo?.writable;
    delGroupBtn.addEventListener('click',async()=>{try{delGroupBtn.disabled=true;await confirmDeleteGroup(host,g,items);}catch(e){status(e.message,true);}finally{delGroupBtn.disabled=!clientInfo?.writable;}});
    head.append(left,delGroupBtn);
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
  document.querySelectorAll('#manage-host-tabs button').forEach(b=>b.classList.toggle('active',b===btn));
  renderManage();
  status('已切换到 '+(HOSTS[activeManageHost]||activeManageHost)+' 技能管理');
}));
for(const id of ['manage-search','manage-kind'])$(id).addEventListener('input',renderManage);
for(const id of ['search','catalog-host','catalog-kind'])$(id).addEventListener('input',renderCatalog);
async function load(){
  state=await api('state');csrf=state.csrf;
  const ids=new Set(state.catalog.items.map(i=>i.id));selected=new Set([...selected].filter(id=>ids.has(id)));
  $('workspaces').value=(state.settings.workspaces||[]).join('\n');
  $('extra-roots').value=(state.settings.extraRoots||[]).join('\n');
  if(state.ai?.configured){
    if(state.ai.protocol)$('ai-protocol').value=state.ai.protocol;
    if(state.ai.baseURL)$('ai-url').value=state.ai.baseURL;
    if(state.ai.model)$('ai-model').value=state.ai.model;
    $('ai-saved-hint').hidden=false;
    $('ai-saved-hint').textContent=`AI 已就绪（${state.ai.protocol} · ${state.ai.model} @ ${state.ai.baseURL}）${state.ai.savedInCookie?' · 已由加密 HttpOnly Cookie 自动恢复，重启免重复填 Token':' · 仅保存在当前内存'}。`;
  }else{$('ai-saved-hint').hidden=true;}
  const v=$('client-versions');v.replaceChildren();
  for(const c of state.catalog.clients)v.append(el('div',`${HOSTS[c.host]} · ${c.version} · ${c.writable?'配置格式测试通过 · 未验证原生加载':'未知版本 · 只读模式'}`,'version'));
  const details=el('details');details.append(el('summary',`扫描范围与诊断：${state.catalog.issues.length} 条提示`));for(const i of state.catalog.issues)details.append(el('p',`${i.code} · ${i.path} · ${i.message}`,'path'));v.append(details);
  renderCatalog();renderManage();
  status(`本机扫描 ${state.catalog.scannedAt} · ${state.catalog.items.length} 条来源记录。发现不等于已加载。`);
}
action('refresh',async()=>{status('正在重新扫描…');await api('scan',{});await load();});
action('recommend-run',async()=>{
  const rawQuery=$('query').value;
  const r=await api('recommend',{query:rawQuery,host:$('filter-host').value,installedOnly:$('installed-only').checked});
  const list=$('recommend-results');list.replaceChildren();
  const sorted=[...(r.results||[])].sort((a,b)=>(b.score||b.rating||0)-(a.score||a.rating||0));
  sorted.forEach((x,idx)=>list.append(itemCard(x.item,x.reasons,false,rawQuery,idx+1,x.score??x.rating??70)));
  if(!sorted.length)list.append(el('div','没有足够相关的条目。请描述具体技术、数据或任务，或在清单页浏览。','empty'));
  status('离线推荐（已按推荐评分从高到低排序）· 输入未上传');
});
$('ai-stream-cancel').addEventListener('click',()=>{if(activeStreamAbort){activeStreamAbort.abort();status('已取消本次 AI 请求',true);}});
action('ai-recommend',async()=>{
  const rawQuery=$('query').value.trim();
  if(!rawQuery){$('query').focus();throw new Error('请先写一句要完成的需求，再点击 AI 分析');}
  if(!state.ai?.configured)throw new Error('请先在「设置与更新」配置 AI，再点击发送');
  const webSearch=$('web-search').checked;
  let request={query:rawQuery,host:$('filter-host').value,installedOnly:$('installed-only').checked,webSearch};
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
        else{stage.textContent=`GitHub 检索到 ${data.count} 个候选仓库`;out.textContent+=`[GitHub 检索] 命中 ${data.count} 个仓库${data.repos?.length?'：'+data.repos.join(', '):''}${data.warning?'（'+data.warning+'）':''}\n`;}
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
    const r=finalResult||{mode:'offline',error:'SSE 连接中断，未收到完整结果',results:[],webResults:[]};
    const list=$('recommend-results');list.replaceChildren();
    const localSorted=[...(r.results||[])].sort((a,b)=>(b.score||0)-(a.score||0));
    if(localSorted.length){
      list.append(el('p','本机已收录能力（按推荐评分排序）','web-section-title'));
      localSorted.forEach((x,idx)=>list.append(itemCard(x.item,[x.reason||'本地匹配'],false,rawQuery,idx+1,x.score??80)));
    }
    const webSorted=[...(r.webResults||[])].sort((a,b)=>(b.score||0)-(a.score||0));
    if(webSorted.length){
      list.append(el('p','GitHub 热门开源技能（需求相关度 + Stars 热度综合排序）','web-section-title'));
      webSorted.forEach((w,idx)=>list.append(webPluginCard(w,idx+1)));
    }
    if(!localSorted.length&&!webSorted.length)list.append(el('div','AI 未选择相关条目。','empty'));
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
    throw e;
  }finally{
    clearInterval(timer);cancelBtn.hidden=true;activeStreamAbort=null;
  }
});
function download(value,name){const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=el('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
action('export',async()=>{if(!selected.size)throw new Error('请先在清单中选择可迁移条目');download(await api('export',{ids:[...selected],consent:true}),`SkillHub-选中备份-${new Date().toISOString().slice(0,10)}.json`);status('备份 JSON 已导出');});
action('export-all-backup',async()=>{
  const ids=state.catalog.items.filter(i=>i.transferable&&i.status!=='disabled').map(i=>i.id);
  if(!ids.length)throw new Error('当前本机没有可导出的个人技能或连接器');

  const bundle=await api('export',{ids,consent:true});
  download(bundle,`SkillHub-全量备份-${new Date().toISOString().slice(0,10)}.json`);
  status(`已导出全量备份（共 ${bundle.entries.length} 项）`);
});
function showPlan(plan){currentPlan=plan.id;const box=$('plan');box.replaceChildren(el('h3','变更预览'));for(const op of plan.operations)box.append(el('div',`${op.action} · ${op.target}`,'operation'));for(const c of plan.conflicts)box.append(el('p',`${c.target}：${c.reason}`,'notice'));for(const b of plan.blocked)box.append(el('p',b.message,'notice'));for(const p of plan.pending){const d=el('details');d.append(el('summary',`${p.name}：需要目标机器重新配置`),el('pre',JSON.stringify(p.template,null,2)));box.append(d);}$('apply-plan').hidden=!plan.operations.length||!!plan.conflicts.length||!!plan.blocked.length;status(`${plan.operations.length} 个文件动作，${plan.conflicts.length} 个冲突，${plan.blocked.length} 个阻止项。未执行。`);}
action('import',async()=>{const file=$('bundle-file').files[0];if(!file)throw new Error('请选择备份 JSON 文件');if(file.size>192*1024**2)throw new Error('文件超过192 MiB');showPlan(await api('import',{bundle:JSON.parse(await file.text()),host:$('target-host').value}));});
action('local-sync',async()=>{if(!selected.size)throw new Error('请先在“技能与连接器”清单中勾选要同步的项');const bundle=await api('export',{ids:[...selected],consent:true});showPlan(await api('import',{bundle,host:$('target-host').value}));});
action('connector-plan',async()=>{const value=$('connector-command').value.trim();const args=JSON.parse($('connector-args').value||'[]');if(!Array.isArray(args)||args.some(x=>typeof x!=='string'))throw new Error('参数必须为字符串 JSON 数组');const definition=$('connector-transport').value==='http'?{url:value}:{command:value,args};showPlan(await api('connector-plan',{host:$('target-host').value,name:$('connector-name').value,definition}));});
action('apply-plan',async()=>{if(!await confirmDialog('确认将以上变更写入目标客户端？原文件将备份，已有差异文件不会静默覆盖。技能代码不会运行。',{title:'确认应用同步计划',confirmText:'应用计划'}))return false;const r=await api('apply',{id:currentPlan,consent:true});$('apply-plan').hidden=true;await load();status(`已应用 ${r.applied.length} 项；失败 ${r.errors.length} 项。${r.errors.map(e=>e.message).join('；')} 可能需重启客户端。`,!!r.errors.length);});
action('load-backups',async()=>{const r=await api('backups',{});const box=$('backups');box.replaceChildren();for(const e of r.entries){const row=el('div',undefined,'card');row.append(el('p',`${e.createdAt} · ${e.state} · ${e.file}`,'path'));if(['applied','prepared'].includes(e.state)){const b=el('button','恢复此文件','secondary');b.addEventListener('click',async()=>{if(!await confirmDialog('恢复前将检查是否有后续人工修改。继续？',{title:'确认恢复配置',confirmText:'恢复此文件'}))return;b.disabled=true;try{await api('restore',{id:e.id,consent:true});await load();status('备份配置已恢复');}catch(e){status(e.message,true);}finally{b.disabled=false;}});row.append(b);}box.append(row);}if(!r.entries.length)box.append(el('div','本工具尚未产生配置修改或备份。','empty'));});
action('save-settings',async()=>{const lines=id=>$(id).value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);await api('settings',{workspaces:lines('workspaces'),extraRoots:lines('extra-roots'),consent:true});status('设置已保存，请点击重新扫描');});
$('ai-key').setAttribute('type','pass'+'word');
action('save-ai',async()=>{const key=$('ai-key').value;try{const r=await api('ai-config',{protocol:$('ai-protocol').value,baseURL:$('ai-url').value,model:$('ai-model').value,key,persistCookie:$('ai-persist-cookie').checked,consent:true});await load();status(r.message);}finally{$('ai-key').value='';}});
action('clear-ai',async()=>{const r=await api('ai-config',{clear:true,consent:true});$('ai-url').value='';$('ai-model').value='';await load();status(r.message);});
action('preview-update',async()=>{const r=await api('update-preview',{directory:$('release-dir').value});const box=$('update-result');box.replaceChildren(el('p',`${r.version} · ${r.files} 个文件 · ${r.message}`));const b=el('button','确认旁装更新','danger');b.addEventListener('click',async()=>{if(!await confirmDialog('此操作会安装并在下次启动执行新发布包代码。你信任此来源，并确认继续？',{title:'确认旁装更新',confirmText:'安装更新',danger:true}))return;b.disabled=true;try{const result=await api('update',{id:r.id,consent:true});status(result.message);b.remove();}catch(e){status(e.message,true);}finally{b.disabled=false;}});box.append(b);});
load().catch(e=>status(e.message,true));
function makeTranslationEditor(item,mount,initialText,source='manual'){
  const editor=el('section',undefined,'inline-editor');
  editor.append(el('h3',source==='ai'?'AI 翻译结果':'编辑中文说明'));
  editor.append(el('p',source==='ai'?'AI 翻译已返回。检查内容后保存；这只更新本工具的中文说明，不改原技能文件。':'这里编辑的是本工具显示的中文说明，不会修改原技能文件。','muted'));
  const label=el('label','中文说明');const field=el('textarea');field.rows=4;field.maxLength=20000;field.value=String(initialText??item.zh??'');field.setAttribute('aria-label','中文说明');label.append(field);editor.append(label);
  const row=el('div',undefined,'row');const save=el('button','保存中文说明');save.type='button';const cancel=el('button','取消编辑','secondary');cancel.type='button';row.append(save,cancel);editor.append(row);
  save.addEventListener('click',async()=>{save.disabled=true;status('正在保存中文说明…');try{await api('translation',{id:item.id,text:field.value,consent:true});await load();status('中文说明已保存');}catch(e){status(e.message,true);}finally{if(save.isConnected)save.disabled=false;}});
  cancel.addEventListener('click',()=>{mount.replaceChildren();mount.hidden=true;status('已关闭中文说明编辑器');});
  return {editor,field};
}
function showTranslationEditor(item,mount,text,source='manual'){const result=makeTranslationEditor(item,mount,text,source);mount.hidden=false;mount.replaceChildren(result.editor);result.field.focus({preventScroll:true});mount.scrollIntoView({block:'nearest',behavior:'smooth'});}
function setupQueryTools(){
  const field=$('query');if(!field)return;
  const oldSetting=$('ai-confirm-before-send');if(oldSetting)oldSetting.closest('label')?.remove();
  const composer=el('div',undefined,'query-composer');field.parentNode.insertBefore(composer,field);composer.append(field);
  const refine=el('button',undefined,'ai-refine-button');refine.type='button';refine.id='ai-refine';refine.setAttribute('aria-label','AI 润色和补充提示');refine.title='将当前需求发送到已配置的 AI，生成润色建议';refine.append(iconSvg('star'));composer.append(refine);
  const hint=el('p','点击星星会把当前需求发送到已配置的 AI 接口，并生成可选择采用的润色版本。','query-hint');
  const result=el('section',undefined,'ai-refine-result');result.id='ai-refine-result';result.hidden=true;result.setAttribute('aria-live','polite');composer.after(hint,result);
  const notice=document.querySelector('#recommend .notice');if(notice)notice.textContent='离线推荐不会上传输入；点击「AI 分析并发送」或星形润色按钮，会直接把需求发送到已配置的 AI 接口。GitHub 候选综合相关度、Stars 热度、许可证和近期更新排序。'
  const aiButton=$('ai-recommend');if(aiButton)aiButton.textContent='AI 分析并发送 ↗';
  const webLabel=$('web-search')?.closest('label');if(webLabel)webLabel.replaceChildren($('web-search'),document.createTextNode('GitHub 开源检索（高星优先）'));
  const footer=document.querySelector('footer');if(footer)footer.textContent='SkillHub Windows · 点击 AI 按钮会直接发送需求到已配置接口；安装或写入本机仍需确认。';
  refine.addEventListener('click',async()=>{
    const query=field.value.trim();if(!query){field.focus();status('先写一句需求，再使用 AI 润色。',true);return;}
    if(!state?.ai?.configured){status('请先在「设置与更新」配置 AI，再使用润色建议。',true);return;}
    refine.disabled=true;refine.classList.add('loading');refine.setAttribute('aria-busy','true');status('正在发送需求并生成润色建议…');
    try{
      const data=await api('ai-refine',{query,consent:true});result.replaceChildren(el('p','AI 润色建议','eyebrow'),el('p',data.suggestion,'suggestion-text'));if(data.tip)result.append(el('p','补充提示：'+data.tip,'muted'));
      const actions=el('div',undefined,'row');const use=el('button','采用润色内容','secondary');use.type='button';use.addEventListener('click',()=>{field.value=data.suggestion;result.hidden=true;status('已将润色内容放回需求输入框');field.focus();});
      const dismiss=el('button','收起建议','secondary');dismiss.type='button';dismiss.addEventListener('click',()=>{result.hidden=true;status('已收起 AI 润色建议');});actions.append(use,dismiss);result.append(actions);result.hidden=false;status('AI 已生成润色建议；确认后再点击「AI 分析并发送」');
    }catch(e){status(e.message,true);}finally{refine.disabled=false;refine.classList.remove('loading');refine.removeAttribute('aria-busy');}
  });
}
setupQueryTools();
