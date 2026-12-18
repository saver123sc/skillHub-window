import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/store.mjs';
import { dataDirectory } from '../src/adapters.mjs';
import { runDailyUpdate } from '../src/auto-update.mjs';

async function appendLog(file, line) {
  try { await fs.appendFile(file, line + '\n', 'utf8'); } catch {}
}

export async function dailyUpdate({ home = os.homedir(), dataDir = process.env.SKILLHUB_DATA_DIR || dataDirectory(), logFile, exec, localize = true } = {}) {
  const store = new Store(dataDir);
  await store.init();
  const logPath = logFile || path.join(store.dir, 'daily-update.log');
  const log = line => { console.log(line); appendLog(logPath, new Date().toISOString() + ' ' + line); };
  log('开始每日更新三端与汉化…');
  const summary = await runDailyUpdate({ home, store, exec, log, localize });
  log(`完成：更新 ${summary.updated} 项，错误 ${summary.errors} 项`);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  dailyUpdate().then(s => { console.log(JSON.stringify(s)); }).catch(e => { console.error('每日更新失败：' + e.message); process.exitCode = 1; });
}
