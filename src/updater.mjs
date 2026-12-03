import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertInside, exists, fail, readBounded, requireConsent, safeRelative, sha256 } from './security.mjs';
import { atomicWrite } from './store.mjs';
export function versionTuple(v) {if(typeof v!=='string'||!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/u.test(v))fail('VERSION','版本号必须为 x.y.z');return v.split('.').map(Number);}
function compare(a,b){a=versionTuple(a);b=versionTuple(b);for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]-b[i];return 0;}
export async function inspectRelease(directory) {
  await assertInside(directory,directory);const manifest=JSON.parse((await readBounded(path.join(directory,'release.json'),16*1024**2)).toString('utf8'));
  if(manifest.schemaVersion!==1||manifest.dataVersion!==1||!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>20000)fail('RELEASE','发布包或数据格式不支持');
  versionTuple(manifest.version);const seen=new Set();let total=0;
  for(const file of manifest.files){safeRelative(file.relative);const key=file.relative.toLowerCase();if(seen.has(key)||key==='release.json')fail('RELEASE','发布文件清单重复');seen.add(key);await assertInside(directory,path.join(directory,...file.relative.split('/')));const bytes=await readBounded(path.join(directory,...file.relative.split('/')),256*1024**2);if(bytes.length!==file.size||sha256(bytes)!==file.hash)fail('HASH','发布文件校验失败');total+=bytes.length;}
  if(total>1024**3)fail('LIMIT','发布包过大');return manifest;
}
export async function stageRelease(directory,destination,consent,currentVersion,preview) {
  requireConsent(consent);const manifest=await inspectRelease(directory);
  if(preview&&JSON.stringify(manifest)!==JSON.stringify(preview))fail('CHANGED','发布包在预览后已变化，请重新预览');
  if(compare(manifest.version,currentVersion)<=0)fail('VERSION','只允许安装更新版本；回退请使用专用入口');
  await assertInside(destination,destination);await fs.mkdir(destination,{recursive:true});const versions=path.join(destination,'versions');await fs.mkdir(versions,{recursive:true});
  const final=path.join(versions,manifest.version);if(await exists(final))fail('EXISTS','此版本已存在，请勿重复安装');
  const staging=path.join(versions,'.staging-'+randomUUID());await fs.mkdir(staging);
  try {
    for(const f of manifest.files){const source=path.join(directory,...f.relative.split('/'));await assertInside(directory,source);const bytes=await readBounded(source,256*1024**2);if(sha256(bytes)!==f.hash)fail('CHANGED','发布包在预览后被修改');const target=path.join(staging,...f.relative.split('/'));await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes,{flag:'wx'});}
    await fs.writeFile(path.join(staging,'release.json'),JSON.stringify(manifest));await inspectRelease(staging);await fs.rename(staging,final);
    const active=path.join(destination,'active.json');const previous=await exists(active)?JSON.parse((await readBounded(active)).toString('utf8')):null;
    await atomicWrite(active,JSON.stringify({version:manifest.version,previous:previous?.version||null,dataVersion:1}));
    return {version:manifest.version,message:'新版本已旁装，下次启动生效；原始程序和用户数据保留'};
  }catch(e){await fs.rm(staging,{force:true,recursive:true});throw e;}
}
export async function rollback(destination) {
  const active=path.join(destination,'active.json');const current=JSON.parse((await readBounded(active)).toString('utf8'));
  if(current.dataVersion!==1)fail('SCHEMA','数据版本不兼容，不能自动回退');
  if(current.previous){versionTuple(current.previous);await inspectRelease(path.join(destination,'versions',current.previous));await atomicWrite(active,JSON.stringify({version:current.previous,previous:null,dataVersion:1}));}
  else await fs.unlink(active);
  return {message:'下次启动将使用上一个已核验版本；用户数据未改动'};
}
