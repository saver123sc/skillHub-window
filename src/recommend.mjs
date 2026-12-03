const SYNONYMS = [
  ['测风塔','测风','缺测','缺失插补','质控','metmast','mast','qc'],
  ['era5','grib','再分析','u/v','netcdf'],
  ['气象','空气密度','气压','热力学','meteorology'],
  ['风资源','尾流','发电量','aep','weibull','微观选址'],
  ['vue','pinia','nuxt'],['react','jsx','tsx'],
  ['重构','精简','简化','refactor','simplify','ponytail'],
  ['排错','报错','故障','调试','debug','bug'],
  ['单测','测试驱动','单元测试','tdd','testing'],
  ['数据库','迁移','迁库','schema','migration','postgres','mysql'],
  ['安全审查','安全','漏洞','security'],['界面','网页设计','视觉','ui','design','hallmark','frontend-design'],
  ['视频','剪辑','动效','video','hyperframes','remotion'],
  ['接口','api','rest'],['文档','说明书','docs','documentation'],
  ['连接器','mcp','connector'],['钩子','hook','hooks','拦截','门禁'],['需求','规划','计划','brainstorm','plan'],
  ['部署','上线','docker','deployment'],['审查','review'],['技能','skill']
];
export function searchKeywords(query) {
  const q=String(query||'').trim().toLowerCase();
  const out=new Set(q.match(/[a-z][a-z0-9_.-]{1,}/gu)||[]);
  for(const group of SYNONYMS)if(group.some(w=>q.includes(w)))for(const w of group)if(/^[a-z0-9-]+$/u.test(w)&&w.length>1){out.add(w);if(out.size>=6)break;}
  if(!out.size&&q)out.add(q.slice(0,24));
  return [...out].slice(0,4);
}
export function recommend(items, query, {host='',installedOnly=false,limit=5}={}) {
  const q=String(query||'').trim().toLowerCase(); if(!q)return [];
  const terms=new Set((q.match(/[a-z][a-z0-9_.-]*/gu)||[]).filter(s=>s.length>1));
  for(const part of q.match(/[㐀-鿿]+/gu)||[])for(let i=0;i<part.length-1;i++)terms.add(part.slice(i,i+2));
  const expanded=[];
  for(const group of SYNONYMS)if(group.some(w=>q.includes(w)))expanded.push(group);
  const matches=[];
  for(const item of items) {
    if(host&&item.host!==host||item.status==='disabled'||installedOnly&&['reference','unknown'].includes(item.status))continue;
    const name=String(item.name||'').toLowerCase(); const text=[name,item.kind||'',item.zh,item.description].join(' ').toLowerCase();
    let score=0;const reasons=[];
    for(const term of terms)if(text.includes(term)){score+=name.includes(term)?9:2;reasons.push(term);}
    for(const group of expanded) { const hit=group.find(w=>name.includes(w))||group.find(w=>text.includes(w));if(hit){score+=name.includes(hit)?12:3;reasons.push(hit);} }
    if(name===q)score+=80;
    if(score>=3){
      const rating=score>=80?Math.min(99,95+Math.floor((score-80)/10)):Math.min(95,Math.max(45,Math.round(45+score*1.15)));
      matches.push({item,score,rating,reasons:[...new Set(reasons)].slice(0,6).map(s=>'命中：'+s)});
    }
  }
  return matches.sort((a,b)=>b.rating-a.rating||b.score-a.score||a.item.name.localeCompare(b.item.name)||a.item.id.localeCompare(b.item.id)).slice(0,Math.min(30,Math.max(1,limit)));
}
