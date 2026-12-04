import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertInside, containsSecret, exists, fail, readBounded, sha256, safeRelative, sensitiveResource } from '../src/security.mjs';
import { inspectRelease } from '../src/updater.mjs';
const DIRS=['src','public','data','node_modules','runtime','scripts','docs/screenshots'];
const FILES=['package.json','package-lock.json','bootstrap.mjs','启动.cmd','回退版本.cmd','README.md','CHANGELOG.md','docs/验收记录.md'];
export async function packageRelease(source,destination,{required=true}={}) {
  source=path.resolve(source);destination=path.resolve(destination);
  if(destination===source||destination.startsWith(source+path.sep))fail('PATH','发布目录必须在源码目录之外');
  await assertInside(destination,destination);
  if(await exists(destination))fail('EXISTS','拒绝覆盖已有发布目录');
  if(required)for(const f of [...FILES,'src/main.mjs','public/index.html','runtime/node.exe','runtime/LICENSE','runtime/provenance.json','data/seed.json','data/support-matrix.json'])if(!await exists(path.join(source,f)))fail('RELEASE','发布必需文件缺失：'+f);
  await fs.mkdir(destination);const files=[];
  try {
    async function copy(relative) {
      safeRelative(relative);
      const dependencySource=/^node_modules\/.*\/credentials\.(?:[cm]?[jt]s|d\.[cm]?ts)(?:\.map)?$/u.test(relative);
      const checked=relative.startsWith('node_modules/')?relative.split('/').map(p=>p==='credentials'?'sdk-credential-module':p).join('/'):relative;
      if(sensitiveResource(checked)&&!dependencySource)fail('SECRET','发布目录中存在敏感文件类型：'+relative);
      const file=path.join(source,...relative.split('/'));await assertInside(source,file);const stat=await fs.lstat(file);
      if(stat.isSymbolicLink())fail('LINK','发布物不允许链接');
      if(stat.isDirectory()){for(const child of await fs.readdir(file))await copy(relative+'/'+child);return;}
      if(relative.startsWith('runtime/')&&!['runtime/node.exe','runtime/LICENSE','runtime/provenance.json'].includes(relative))return;
      const bytes=await readBounded(file,256*1024**2);
      if(!relative.startsWith('node_modules/')&&!relative.endsWith('.exe')&&containsSecret(bytes))fail('SECRET','发布文件可能包含凭证，请人工检查：'+relative);
      const target=path.join(destination,...relative.split('/'));await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes,{flag:'wx'});files.push({relative,size:bytes.length,hash:sha256(bytes)});
    }
    for(const name of [...DIRS,...FILES])if(await exists(path.join(source,name)))await copy(name);
    const pkg=JSON.parse((await fs.readFile(path.join(source,'package.json'))).toString('utf8'));
    const manifest={schemaVersion:1,version:pkg.version,dataVersion:1,platform:'win32-x64',files:files.sort((a,b)=>a.relative.localeCompare(b.relative))};
    await fs.writeFile(path.join(destination,'release.json'),JSON.stringify(manifest,null,2),{flag:'wx'});await inspectRelease(destination);return manifest;
  } catch(e) {await fs.rm(destination,{recursive:true,force:true});throw e;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const source=path.resolve(import.meta.dirname,'..');const pkg=JSON.parse(await fs.readFile(path.join(source,'package.json'),'utf8'));const destination=process.argv[2]||path.resolve(source,'../SkillHub-Windows-'+pkg.version+'-portable');const manifest=await packageRelease(source,destination);console.log(JSON.stringify({destination,version:manifest.version,files:manifest.files.length}));}
