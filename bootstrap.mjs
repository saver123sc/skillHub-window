import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataDirectory } from './src/adapters.mjs';
import { inspectRelease, rollback, versionTuple } from './src/updater.mjs';
const root=import.meta.dirname;
const dataDir=process.env.SKILLHUB_DATA_DIR||dataDirectory();
const updates=path.join(dataDir,'updates');
try {
  if(process.platform!=='win32'||process.arch!=='x64')throw new Error('此发布包仅支持 Windows x64。');
  if(process.argv.includes('--rollback')){console.log((await rollback(updates)).message);}
  else {
    let entry=path.join(root,'src/main.mjs'),active;
    try{active=JSON.parse(await fs.readFile(path.join(updates,'active.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    if(active){versionTuple(active.version);if(active.dataVersion!==1)throw new Error('升级数据版本不支持');const next=path.join(updates,'versions',active.version);await inspectRelease(next);entry=path.join(next,'src/main.mjs');}
    const {start}=await import(pathToFileURL(entry).href);await start({root:path.dirname(path.dirname(entry)),dataDir,openBrowser:!process.argv.includes('--no-browser')});
  }
}catch(e){console.error('启动未成功：'+e.message+'。请保留用户数据；可使用回退版本.cmd。');process.exitCode=1;}
