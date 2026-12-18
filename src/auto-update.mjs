import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { exists, fail, safeText } from './security.mjs';
import { planLocalization } from './localization.mjs';
import { applyPlan } from './migration.mjs';

const execFileAsync = promisify(execFile);
export const TASK_NAME = 'SkillHub-DailyUpdate';
export const DEFAULT_TIME = '03:00';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/u;

export function validTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

async function defaultExec(file, args, { timeout = 120000 } = {}) {
  const { stdout, stderr } = await execFileAsync(file, args, { timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' });
  return { stdout: String(stdout || ''), stderr: String(stderr || '') };
}

export async function findClientBinaries(home = os.homedir()) {
  const pick = async list => {
    for (const p of list) if (await exists(p)) return p;
    return null;
  };
  const claude = await pick([path.join(home, '.local/bin/claude.exe'), path.join(home, '.local/bin/claude')]);
  let codex = null;
  try {
    const active = JSON.parse((await fs.readFile(path.join(home, '.t3/tools/codex/active.json'), 'utf8')).replace(/^\uFEFF/u, ''));
    if (active?.version) {
      const p = path.join(home, '.t3/tools/codex', active.version, 'bin/codex.exe');
      if (await exists(p)) codex = p;
    }
  } catch {}
  if (!codex) {
    try {
      const dir = path.join(home, '.t3/tools/codex');
      const versions = (await fs.readdir(dir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of versions) {
        const p = path.join(dir, v, 'bin/codex.exe');
        if (await exists(p)) { codex = p; break; }
      }
    } catch {}
  }
  if (!codex) {
    try {
      const base = path.join(home, 'AppData/Local/OpenAI/Codex/bin');
      const found = [];
      for (const hash of await fs.readdir(base)) {
        const p = path.join(base, hash, 'codex.exe');
        if (await exists(p)) found.push({ p, mtime: (await fs.stat(p)).mtimeMs });
      }
      found.sort((a, b) => b.mtime - a.mtime);
      if (found[0]) codex = found[0].p;
    } catch {}
  }
  if (!codex) {
    const p = path.join(home, '.codex/packages/standalone/current/bin/codex.exe');
    if (await exists(p)) codex = p;
  }
  const agy = await pick([path.join(home, 'AppData/Local/agy/bin/agy.exe'), path.join(home, 'AppData/Local/magpie-agy-cli/agy.exe')]);
  return { claude: claude || 'claude', codex: codex || 'codex', agy: agy || 'agy' };
}

function parseJsonOutput(text) {
  const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const v = JSON.parse(lines[i]); if (v && typeof v === 'object') return v; } catch {}
  }
  try { const v = JSON.parse(text); if (v && typeof v === 'object') return v; } catch {}
  return null;
}

function firstLine(text) {
  return String(text || '').trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0] || '';
}

async function latestVersionDir(home, market, plugin) {
  try {
    const base = path.join(home, '.codex/plugins/cache', market, plugin);
    const dirs = (await fs.readdir(base, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return dirs[0] || null;
  } catch { return null; }
}

export async function updateClaude({ home = os.homedir(), exec = defaultExec, binaries, log = () => {} } = {}) {
  const exe = binaries?.claude || (await findClientBinaries(home)).claude;
  const step = { id: 'claude', label: 'Claude Code', status: 'up-to-date', detail: '', changes: [] };
  const notes = [];
  try {
    const r = await exec(exe, ['update'], { timeout: 180000 });
    const text = `${r.stdout}${r.stderr}`.trim();
    const line = firstLine(text);
    if (/up to date|up-to-date/iu.test(text)) notes.push(line || 'CLI 已是最新');
    else { if (line) notes.push(line); if (/updated|installed/iu.test(text)) step.changes.push('CLI 已更新'); }
  } catch (e) { notes.push('CLI 更新提示：' + safeText(e.message, 140)); }
  try { await exec(exe, ['plugin', 'marketplace', 'update'], { timeout: 180000 }); } catch (e) { notes.push('插件市场更新失败：' + safeText(e.message, 140)); }
  try {
    const listed = await exec(exe, ['plugin', 'list', '--json'], { timeout: 120000 });
    const list = JSON.parse(listed.stdout);
    for (const p of Array.isArray(list) ? list : []) {
      if (!p?.id || p.scope !== 'user' || String(p.id).endsWith('@builtin')) continue;
      try {
        const r = await exec(exe, ['plugin', 'update', p.id, '--yes', '--scope', 'user', '--json'], { timeout: 180000 });
        const data = parseJsonOutput(r.stdout) || {};
        if (data.oldVersion && data.newVersion && data.oldVersion !== data.newVersion) step.changes.push(`${p.id}: ${data.oldVersion} → ${data.newVersion}`);
        else if (data.updateOutcome && data.updateOutcome !== 'up_to_date') step.changes.push(`${p.id}: ${data.updateOutcome}`);
      } catch (e) { notes.push(`${p.id} 更新失败：` + safeText(e.message, 120)); }
    }
  } catch (e) { notes.push('插件列表读取失败：' + safeText(e.message, 140)); }
  if (step.changes.length) step.status = 'updated';
  step.detail = [step.changes.join('；'), ...notes].filter(Boolean).join(' · ');
  log(`[claude] ${step.status} ${step.detail}`);
  return step;
}

export async function updateCodex({ home = os.homedir(), exec = defaultExec, binaries, log = () => {} } = {}) {
  const exe = binaries?.codex || (await findClientBinaries(home)).codex;
  const step = { id: 'codex', label: 'Codex', status: 'up-to-date', detail: '', changes: [] };
  const notes = [];
  let cfg = {};
  try { cfg = parseToml(await fs.readFile(path.join(home, '.codex/config.toml'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') notes.push('配置读取失败：' + safeText(e.message, 120)); }
  const gitMarkets = Object.entries(cfg.marketplaces || {}).filter(([, v]) => v?.source_type === 'git').map(([k]) => k);
  if (gitMarkets.length) {
    try {
      const up = await exec(exe, ['plugin', 'marketplace', 'upgrade'], { timeout: 300000 });
      notes.push(firstLine(up.stdout) || '插件市场快照已刷新');
    } catch (e) { notes.push('插件市场刷新失败：' + safeText(e.message, 140)); }
    for (const id of Object.keys(cfg.plugins || {})) {
      const [plugin, market] = id.split('@');
      if (!gitMarkets.includes(market)) continue;
      const before = await latestVersionDir(home, market, plugin);
      try {
        const r = await exec(exe, ['plugin', 'add', id, '--json'], { timeout: 300000 });
        const data = parseJsonOutput(r.stdout) || {};
        const after = data.version || (await latestVersionDir(home, market, plugin));
        if (after && before && after !== before) step.changes.push(`${id}: ${before} → ${after}`);
        else if (after && !before) step.changes.push(`${id}: ${after}`);
      } catch (e) { notes.push(`${id} 更新失败：` + safeText(e.message, 120)); }
    }
  }
  try {
    const u = await exec(exe, ['update'], { timeout: 180000 });
    const text = `${u.stdout}${u.stderr}`.trim();
    const line = firstLine(text);
    if (line) notes.push('CLI：' + safeText(line, 140));
    if (/updated|installed/iu.test(text) && !/could not detect/iu.test(text)) step.changes.push('CLI 已更新');
  } catch (e) { notes.push('CLI 更新提示：' + safeText(e.message, 120)); }
  if (step.changes.length) step.status = 'updated';
  step.detail = [step.changes.join('；'), ...notes].filter(Boolean).join(' · ');
  log(`[codex] ${step.status} ${step.detail}`);
  return step;
}

export async function updateAgy({ home = os.homedir(), exec = defaultExec, binaries, log = () => {} } = {}) {
  const exe = binaries?.agy || (await findClientBinaries(home)).agy;
  const step = { id: 'agy', label: 'Antigravity', status: 'up-to-date', detail: '', changes: [] };
  const notes = [];
  try {
    const r = await exec(exe, ['update'], { timeout: 300000 });
    const text = `${r.stdout}${r.stderr}`.trim();
    const line = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
    notes.push(line || 'CLI 已检查');
    if (!/latest/iu.test(text) && /updated|installed/iu.test(text)) step.changes.push('CLI 已更新');
  } catch (e) { notes.push('CLI 更新失败：' + safeText(e.message, 140)); }
  const dir = path.join(home, '.gemini/config/plugins');
  let names = [];
  try { names = await fs.readdir(dir); } catch {}
  for (const name of names) {
    const repo = path.join(dir, name);
    if (!(await exists(path.join(repo, '.git')))) continue;
    try {
      await exec('git', ['-C', repo, 'fetch', '--quiet'], { timeout: 180000 });
      const count = await exec('git', ['-C', repo, 'rev-list', '--count', 'HEAD..@{u}'], { timeout: 30000 });
      const behind = Number(String(count.stdout).trim() || 0);
      if (!behind) continue;
      const stashedOut = await exec('git', ['-C', repo, 'stash', 'push', '-u', '-m', 'skillhub-daily-update'], { timeout: 60000 });
      const stashed = !/No local changes to save/iu.test(`${stashedOut.stdout}${stashedOut.stderr}`);
      await exec('git', ['-C', repo, 'merge', '--ff-only', '@{u}'], { timeout: 120000 });
      let conflict = false;
      if (stashed) {
        try { await exec('git', ['-C', repo, 'stash', 'pop'], { timeout: 60000 }); }
        catch { conflict = true; try { await exec('git', ['-C', repo, 'checkout', '--', '.'], { timeout: 60000 }); } catch {} }
      }
      step.changes.push(`${name}: 更新 ${behind} 个提交${conflict ? '（本地汉化与上游冲突，已保留 stash 并恢复上游文件）' : ''}`);
    } catch (e) { notes.push(`${name} 更新失败：` + safeText(e.message, 120)); }
  }
  if (step.changes.length) step.status = 'updated';
  step.detail = [step.changes.join('；'), ...notes].filter(Boolean).join(' · ');
  log(`[agy] ${step.status} ${step.detail}`);
  return step;
}

export async function updateSkillsCli({ exec = defaultExec, log = () => {} } = {}) {
  const step = { id: 'skills', label: 'skills CLI', status: 'up-to-date', detail: '', changes: [] };
  try {
    const r = await exec(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'skills update -g -y'], { timeout: 180000 });
    const text = `${r.stdout}${r.stderr}`.trim();
    const tail = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(-1)[0] || '';
    step.detail = safeText(tail, 160);
    if (!/up to date|already/iu.test(text) && /updated|upgraded|installed/iu.test(text)) { step.status = 'updated'; step.changes.push('全局技能已更新'); }
  } catch (e) { step.status = 'skipped'; step.detail = '未找到或无法运行 skills CLI：' + safeText(e.message, 120); }
  log(`[skills] ${step.status} ${step.detail}`);
  return step;
}

export async function localizeAfterUpdate({ home = os.homedir(), store, log = () => {} } = {}) {
  const step = { id: 'localize', label: '中文说明', status: 'up-to-date', detail: '', changes: [] };
  if (!store) fail('INPUT', '缺少数据存储');
  try {
    const { plan, report } = await planLocalization({ home, scope: 'all' });
    const counts = `可恢复 ${report.ready} 条 · 已有中文 ${report.chinese} 条 · 待复核 ${report.review.length} 项`;
    if (!plan.operations.length) { step.detail = counts; log(`[localize] ${step.detail}`); return step; }
    const result = await applyPlan(plan, true, store);
    const applied = result.applied?.length || 0;
    const errors = result.errors || [];
    step.status = errors.length ? 'error' : 'updated';
    if (applied) step.changes.push(`写入 ${applied} 个文件`);
    step.detail = `${counts} · 写入 ${applied} 个文件${errors.length ? ' · 错误：' + safeText(errors[0].message, 120) : ''}`;
  } catch (e) { step.status = 'error'; step.detail = '汉化失败：' + safeText(e.message, 160); }
  log(`[localize] ${step.status} ${step.detail}`);
  return step;
}

export async function runDailyUpdate({ home = os.homedir(), store, exec = defaultExec, log = () => {}, binaries, localize = true } = {}) {
  const startedAt = new Date().toISOString();
  if (!store) fail('INPUT', '缺少数据存储');
  const bins = binaries || (await findClientBinaries(home));
  const steps = [];
  steps.push(await updateClaude({ home, exec, log, binaries: bins }));
  steps.push(await updateCodex({ home, exec, log, binaries: bins }));
  steps.push(await updateAgy({ home, exec, log, binaries: bins }));
  steps.push(await updateSkillsCli({ exec, log }));
  if (localize) steps.push(await localizeAfterUpdate({ home, store, log }));
  const summary = { startedAt, finishedAt: new Date().toISOString(), updated: steps.filter(s => s.status === 'updated').length, errors: steps.filter(s => s.status === 'error').length, steps };
  try { await store.write('daily-last', summary); } catch {}
  return summary;
}

export function parseScheduleXml(xml) {
  const text = String(xml || '');
  const time = /<StartBoundary>[^<]*T(\d\d:\d\d)/u.exec(text)?.[1] || null;
  const enabledMatch = /<Settings>[\s\S]*?<Enabled>(true|false)<\/Enabled>/u.exec(text);
  return { registered: true, name: TASK_NAME, time, enabled: enabledMatch ? enabledMatch[1] === 'true' : true };
}

export function scheduleCreateArgs({ time, node = process.execPath, script } = {}) {
  if (!validTime(time)) fail('INPUT', '请使用 24 小时制 HH:MM，例如 03:30');
  if (!script) fail('INPUT', '缺少更新脚本路径');
  return ['/Create', '/F', '/SC', 'DAILY', '/ST', time, '/TN', TASK_NAME, '/TR', `"${node}" "${script}"`];
}

export async function getSchedule({ exec = defaultExec } = {}) {
  try {
    const r = await exec('schtasks.exe', ['/Query', '/TN', TASK_NAME, '/XML'], { timeout: 15000 });
    return parseScheduleXml(r.stdout);
  } catch { return { registered: false, name: TASK_NAME, time: null, enabled: false }; }
}

export async function setSchedule({ time, enabled = true, node = process.execPath, script, exec = defaultExec } = {}) {
  if (enabled) {
    await exec('schtasks.exe', scheduleCreateArgs({ time, node, script }), { timeout: 30000 });
    return { ...(await getSchedule({ exec })), message: `已设置每天 ${time} 自动更新三端并汉化` };
  }
  try { await exec('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F'], { timeout: 15000 }); } catch {}
  return { registered: false, name: TASK_NAME, time: null, enabled: false, message: '已关闭每日自动更新计划' };
}
