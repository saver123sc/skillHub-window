import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { Store } from './store.mjs';
import { dataDirectory } from './adapters.mjs';
import { createApp } from './server.mjs';
export async function start({root=path.resolve(import.meta.dirname,'..'),dataDir=dataDirectory(),home=os.homedir(),openBrowser=true,versions}={}) {
  const store=new Store(dataDir);await store.init();
  const app=await createApp({root,store,home,versions});const bootstrap=path.join(store.dir,'open-'+process.pid+'.html');
  const html='<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>技能管家安全启动</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(ellipse at 80% 0%,rgba(16,185,129,.12),transparent 48%),#f6faf8;font-family:"Segoe UI","Microsoft YaHei",sans-serif;color:#15252d}main{max-width:440px;margin:20px;padding:32px;background:#fff;border:1px solid #dce8e2;border-radius:16px;box-shadow:0 12px 32px rgba(15,42,34,.07)}h1{margin:0 0 10px;font-size:24px}p{margin:0 0 22px;color:#586e7a;line-height:1.65;font-size:14px}button{border:0;background:#0f9f76;color:#fff;padding:11px 20px;border-radius:10px;font:600 14px inherit;cursor:pointer}button:hover{background:#0b8562}</style><main><h1>正在进入本机技能管家…</h1><p>正在完成本地安全授权并自动跳转；如未自动进入请点击下方按钮。</p><form method="post" action="'+app.url+'/bootstrap"><input type="hidden" name="token" value="'+app.bootstrapToken+'"><button type="submit">进入技能管家</button></form></main><script>document.forms[0].submit();</script>';
  await fs.writeFile(bootstrap,html,{flag:'wx',mode:0o600});
  const close=async()=>{await fs.rm(bootstrap,{force:true});await app.close();};
  if(openBrowser){const explorer=path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe');execFile(explorer,[bootstrap],{windowsHide:true},error=>{if(error)console.log('请手动打开安全启动文件：'+bootstrap);});}
  console.log('技能管家已启动。请在本机打开安全启动文件：'+bootstrap+'\n使用完毕可关闭此终端。');
  let stopping=false;const stop=async()=>{if(stopping)return;stopping=true;await close();process.exit(0);};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  return {app,bootstrap,close};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)start({dataDir:process.env.SKILLHUB_DATA_DIR||dataDirectory(),openBrowser:!process.argv.includes('--no-browser')}).catch(()=>{console.error('启动失败：请检查数据目录权限、数据版本与运行时。原数据未清空。');process.exitCode=1;});
