import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { createApp } from '../src/server.mjs';
import { validTime, scheduleCreateArgs, parseScheduleXml, getSchedule, setSchedule, updateClaude, updateCodex, updateAgy, updateSkillsCli, localizeAfterUpdate, runDailyUpdate, TASK_NAME } from '../src/auto-update.mjs';

async function tmp(t) { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skillhub-autoupdate-')); t.after(() => fs.rm(dir, { force: true, recursive: true })); return dir; }
async function put(root, rel, text) { const p = path.join(root, rel); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, text); return p; }
const versions = { claude: '2.1.335', codex: '0.173.0', agy: '1.5.12' };

test('auto-update: time validation and schtasks arguments', () => {
  for (const ok of ['00:00', '03:30', '23:59']) assert.equal(validTime(ok), true, ok);
  for (const bad of ['24:00', '3:30', '03:60', '', null, '03:30:00']) assert.equal(validTime(bad), false, String(bad));
  const args = scheduleCreateArgs({ time: '04:15', node: 'C:/node.exe', script: 'C:/repo/scripts/daily-update.mjs' });
  assert.ok(args.includes(TASK_NAME)); assert.equal(args[args.indexOf('/ST') + 1], '04:15');
  assert.equal(args[args.indexOf('/TR') + 1], '"C:/node.exe" "C:/repo/scripts/daily-update.mjs"');
  assert.throws(() => scheduleCreateArgs({ time: '25:00', node: 'n', script: 's' }));
});

test('auto-update: schedule XML parsing and set/get with injected exec', async () => {
  const xml = '<Task><Triggers><CalendarTrigger><StartBoundary>2026-12-18T09:30:00</StartBoundary></CalendarTrigger></Triggers><Settings><Enabled>true</Enabled></Settings></Task>';
  assert.deepEqual(parseScheduleXml(xml), { registered: true, name: TASK_NAME, time: '09:30', enabled: true });
  const calls = [];
  const exec = async (file, args) => {
    calls.push([file, args]);
    if (args.includes('/Query')) return { stdout: xml, stderr: '' };
    return { stdout: '成功', stderr: '' };
  };
  const saved = await setSchedule({ time: '09:30', enabled: true, node: 'n', script: 's', exec });
  assert.equal(saved.time, '09:30'); assert.ok(calls[0][1].includes('/Create'));
  const removed = await setSchedule({ enabled: false, exec });
  assert.equal(removed.registered, false); assert.ok(calls.some(c => c[1].includes('/Delete')));
  const missing = await getSchedule({ exec: async () => { throw new Error('not found'); } });
  assert.equal(missing.registered, false);
});

test('auto-update: claude/codex/agy/skills steps detect changes and stay safe on errors', async t => {
  const home = await tmp(t);
  await put(home, '.codex/config.toml', 'model = "x"\n[plugins."ecc@ecc"]\nenabled = true\n[plugins."local@local"]\nenabled = true\n[marketplaces.ecc]\nsource_type = "git"\nsource = "https://github.com/a/b.git"\n[marketplaces.local]\nsource_type = "local"\nsource = "C:/x"\n');
  await put(home, '.codex/plugins/cache/ecc/ecc/2.2.3/.codex-plugin/plugin.json', '{}');
  const calls = [];
  const exec = async (file, args) => {
    calls.push([file, ...args]);
    const joined = args.join(' ');
    if (joined === 'update') return { stdout: 'Current version: 1.0\nClaude Code is up to date', stderr: '' };
    if (joined === 'plugin marketplace update') return { stdout: 'ok', stderr: '' };
    if (joined === 'plugin list --json') return { stdout: JSON.stringify([{ id: 'ecc@ecc', scope: 'user' }, { id: 'x@builtin', scope: 'user' }]), stderr: '' };
    if (joined.startsWith('plugin update ecc@ecc')) return { stdout: JSON.stringify({ outcome: 'ok', oldVersion: '2.2.2', newVersion: '2.2.3' }), stderr: '' };
    if (joined === 'plugin marketplace upgrade') return { stdout: 'Upgraded 1 marketplace(s).', stderr: '' };
    if (joined === 'plugin add ecc@ecc --json') { await put(home, '.codex/plugins/cache/ecc/ecc/2.2.4/.codex-plugin/plugin.json', '{}'); return { stdout: JSON.stringify({ version: '2.2.4' }), stderr: '' }; }
    if (joined === 'update' && file === 'codex') return { stdout: 'updated', stderr: '' };
    if (file === 'agy') return { stdout: '✓ You are already on the latest version.', stderr: '' };
    if (file === 'git') {
      if (args.includes('rev-list')) return { stdout: '2', stderr: '' };
      return { stdout: '', stderr: '' };
    }
    if (args.includes('skills update')) return { stdout: '✓ All global skills are up to date', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  await put(home, '.gemini/config/plugins/demo/.git/HEAD', 'ref');
  await put(home, '.gemini/config/plugins/demo/skills/x/SKILL.md', '---\nname: x\ndescription: d\n---\n');
  const claude = await updateClaude({ home, exec, binaries: { claude: 'claude' } });
  assert.equal(claude.status, 'updated'); assert.ok(claude.changes.some(c => c.includes('2.2.2 → 2.2.3')));
  assert.ok(!claude.changes.some(c => c.includes('builtin')));
  const codex = await updateCodex({ home, exec, binaries: { codex: 'codex' } });
  assert.equal(codex.status, 'updated'); assert.ok(codex.changes.some(c => c.includes('2.2.3 → 2.2.4')));
  assert.ok(!codex.changes.some(c => c.includes('local@local')));
  const agy = await updateAgy({ home, exec, binaries: { agy: 'agy' } });
  assert.equal(agy.status, 'updated'); assert.ok(agy.changes.some(c => c.includes('demo') && c.includes('2 个提交')));
  const skills = await updateSkillsCli({ exec });
  assert.equal(skills.status, 'up-to-date');
});

test('auto-update: localization applies dictionary matches, backs up and records summary', async t => {
  const home = await tmp(t);
  const dict = JSON.parse(await fs.readFile(path.resolve(import.meta.dirname, '..', 'data', 'native-localization.zh-CN.json'), 'utf8'));
  const original = dict.files['.claude/skills/ui-ux-pro-max/SKILL.md'][0].original;
  await put(home, '.claude/skills/ui-ux-pro-max/SKILL.md', `---\nname: ui-ux-pro-max\ndescription: ${JSON.stringify(original)}\n---\n# body\n`);
  const store = new Store(path.join(home, 'private')); await store.init();
  const step = await localizeAfterUpdate({ home, store });
  assert.equal(step.status, 'updated'); assert.ok(step.changes[0].includes('1 个文件'));
  const text = await fs.readFile(path.join(home, '.claude/skills/ui-ux-pro-max/SKILL.md'), 'utf8');
  assert.ok(text.includes('适用于 Web、移动端和桌面端的 UI/UX 设计'));
  assert.equal((await store.read('journal', [])).length, 1);
  const again = await localizeAfterUpdate({ home, store });
  assert.equal(again.status, 'up-to-date');
  const exec = async () => ({ stdout: '✓ All global skills are up to date', stderr: '' });
  const summary = await runDailyUpdate({ home, store, exec, binaries: { claude: 'c', codex: 'x', agy: 'a' }, localize: true });
  assert.ok(summary.steps.some(s => s.id === 'localize'));
  assert.equal((await store.read('daily-last', null)).steps.length, summary.steps.length);
});

test('auto-update server: state includes schedule, consent and time validated, run updates state', async t => {
  const home = await tmp(t), store = new Store(path.join(home, 'private')); await store.init();
  let schedule = { registered: false, name: TASK_NAME, time: null, enabled: false };
  let runs = 0;
  const app = await createApp({
    home, store, root: path.resolve(import.meta.dirname, '..'), versions,
    autoUpdateDeps: {
      getSchedule: async () => schedule,
      setSchedule: async ({ time, enabled }) => { schedule = enabled ? { registered: true, name: TASK_NAME, time, enabled: true } : { registered: false, name: TASK_NAME, time: null, enabled: false }; return { ...schedule, message: 'ok' }; },
      runDailyUpdate: async () => { runs++; const summary = { startedAt: 'a', finishedAt: 'b', updated: 0, errors: 0, steps: [] }; await store.write('daily-last', summary); return summary; },
    },
  });
  t.after(() => app.close());
  const boot = await fetch(app.url + '/bootstrap', { method: 'POST', body: new URLSearchParams({ token: app.bootstrapToken }), redirect: 'manual' });
  const cookie = boot.headers.get('set-cookie').split(';')[0];
  const state = await (await fetch(app.url + '/api/state', { headers: { cookie } })).json();
  assert.equal(state.autoUpdate.schedule.registered, false);
  assert.equal(state.autoUpdate.defaultTime, '03:00');
  const post = (route, body) => fetch(app.url + '/api/' + route, { method: 'POST', headers: { cookie, Origin: app.url, 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf }, body: JSON.stringify(body) });
  assert.equal((await post('auto-update-schedule', { time: '03:30', enabled: true })).status, 400);
  assert.equal((await post('auto-update-schedule', { time: '25:00', enabled: true, consent: true })).status, 400);
  const saved = await (await post('auto-update-schedule', { time: '03:30', enabled: true, consent: true })).json();
  assert.equal(saved.time, '03:30'); assert.equal(saved.autoUpdate.schedule.registered, true);
  const ran = await (await post('auto-update-run', { consent: true })).json();
  assert.equal(runs, 1); assert.equal(ran.autoUpdate.last.finishedAt, 'b');
});
