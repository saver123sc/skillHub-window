import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { appendConnector, readConnectorConfig, connectorTemplate } from '../src/adapters.mjs';
import { scanCatalog } from '../src/catalog.mjs';
import { recommend } from '../src/recommend.mjs';
import { exportBundle, validateBundle, planMigration, applyPlan } from '../src/migration.mjs';
import { analyzeCandidates, translateDescription } from '../src/ai.mjs';
import { inspectRelease, stageRelease } from '../src/updater.mjs';
import { createApp } from '../src/server.mjs';
import { Store } from '../src/store.mjs';
import { sha256 } from '../src/security.mjs';

async function temp(t) { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skillhub-fixture-')); t.after(() => fs.rm(dir, { force: true, recursive: true })); return dir; }
async function put(root, name, text) { const p = path.join(root, name); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, text); return p; }
const versions = { claude: '2.1.335', codex: '0.173.0', agy: '1.5.12' };
async function skill(root, relative, name = 'wind', description = '测风塔缺测数据质量检查') {
  return put(root, relative + '/SKILL.md', `---\nname: ${name}\ndescription: ${description}\nlicense: MIT\n---\n检查数据。\n`);
}
test('adapters: preserve JSONC comments and TOML unrelated tables; refuse duplicates', () => {
  const input = '// 保留注释\n{"theme":"dark","mcpServers":{}}';
  const template = { command: 'node', args: ['server.mjs'] };
  const result = appendConnector('claude', input, '中文', template);
  assert.match(result, /保留注释/); assert.equal(readConnectorConfig('claude', result)['中文'].command, 'node');
  const toml = '# keep\nmodel="custom"\n[features]\nhello=true\n';
  const edited = appendConnector('codex', toml, '中文', { url: 'https://example.com/mcp' });
  assert.ok(edited.startsWith(toml)); assert.equal(readConnectorConfig('codex', edited)['中文'].url, 'https://example.com/mcp');
  assert.throws(() => appendConnector('codex', edited, '中文', template));
  assert.throws(() => appendConnector('claude', '[]', 'x', template));
});
test('adapters: secrets hidden in all connector fields become explicit target setup', () => {
  const raw = { command: 'C:/Users/owner/bin/tool.exe', args: ['--token', 'private-value'], env: { SECRET: 'private-value' }, headers: { Authorization: 'private-value' }, url: 'https://user:private-value@example.com/mcp?token=private-value' };
  const clean = connectorTemplate(raw);
  assert.ok(!JSON.stringify(clean).includes('private-value'));
  assert.ok(clean.needsSetup.length > 0);
});
test('catalog: per-host identities, malformed metadata, plugin disabled and removed skills', async t => {
  const home = await temp(t);
  const first = await skill(home, '.claude/skills/wind');
  await skill(home, '.agents/skills/wind');
  await put(home, '.claude/skills/bad/SKILL.md', '---\nname: [\n---');
  await put(home, '.claude/settings.json', '{"enabledPlugins":{"test@local":false}}');
  const plugin = path.join(home, 'plugin'); await skill(plugin, 'skills/wind');
  await put(home, '.claude/plugins/installed_plugins.json', JSON.stringify({ plugins: { 'test@local': [{ installPath: plugin, version: '1.0.0', scope: 'user' }] } }));
  const scan = await scanCatalog({ home, versions });
  assert.ok(scan.items.filter(x => x.name === 'wind').length >= 3);
  assert.equal(new Set(scan.items.map(x => x.id)).size, scan.items.length);
  assert.ok(scan.items.some(x => x.status === 'disabled'));
  assert.ok(scan.issues.some(x => x.code === 'PARSE'));
  assert.ok(!scan.items.some(x => x.status === 'loaded'));
  await fs.unlink(first);
  assert.ok(!(await scanCatalog({ home, versions })).items.some(x => x.path === first));
});
test('recommend: Chinese task synonyms, host filtering, zero irrelevant and stable ranking', () => {
  const items = [
    { id: 'mast', name: 'metmast-processing-specialist', host: 'claude', status: 'discovered', description: '测风塔质控 缺失插补', zh: '' },
    { id: 'era', name: 'era5-data-specialist', host: 'codex', status: 'discovered', description: 'ERA5 风向 u/v 时区', zh: '' },
    { id: 'vue', name: 'vue-patterns', host: 'claude', status: 'discovered', description: 'Vue 前端开发 重构', zh: '' }
  ];
  assert.equal(recommend(items, '测风塔缺测怎么办')[0].item.id, 'mast');
  assert.equal(recommend(items, 'ERA5风向不正确')[0].item.id, 'era');
  assert.equal(recommend(items, 'Vue重构')[0].item.id, 'vue');
  assert.equal(recommend(items, 'xyzzqv9988').length, 0);
  assert.equal(recommend(items, 'ERA5风向', { host: 'claude' }).length, 0);
  assert.deepEqual(recommend(items, 'Vue重构'), recommend(items, 'Vue重构'));
});
async function bundleFixture(t) {
  const home = await temp(t); await skill(home, '.claude/skills/wind');
  await put(home, '.claude/skills/wind/references/中文.txt', '完整资源');
  const scan = await scanCatalog({ home, versions });
  const item = scan.items.find(x => x.name === 'wind' && x.kind === 'skill');
  const bundle = await exportBundle(scan.items, [item.id], true);
  return { home, item, bundle };
}
test('migration: full resources, preview confirmation, collision, idempotence and recovery', async t => {
  const { bundle } = await bundleFixture(t); const home = await temp(t);
  const store = new Store(path.join(home, 'private')); await store.init();
  const plan = await planMigration(bundle, 'codex', { home, versions });
  assert.equal(plan.blocked.length, 0); assert.ok(plan.operations.length >= 2);
  await assert.rejects(applyPlan(plan, false, store));
  const applied = await applyPlan(plan, true, store); assert.equal(applied.errors.length, 0);
  assert.equal(await fs.readFile(path.join(home, '.agents/skills/wind/references/中文.txt'), 'utf8'), '完整资源');
  assert.equal((await planMigration(bundle, 'codex', { home, versions })).operations.length, 0);
  await put(home, '.agents/skills/wind/SKILL.md', 'changed by owner');
  assert.ok((await planMigration(bundle, 'codex', { home, versions })).conflicts.length > 0);
  const journal = await store.read('journal', []); await store.restore(journal.find(x => x.file.endsWith('中文.txt')).id);
  await assert.rejects(fs.access(path.join(home, '.agents/skills/wind/references/中文.txt')));
});
test('migration: invalid hashes, traversal, case collision, unknown schema and secret resources rejected', async t => {
  const { bundle } = await bundleFixture(t);
  for (const change of [b => b.schemaVersion = 99, b => b.entries[0].files[0].relative = '../escape', b => b.entries[0].files[0].hash = 'wrong', b => b.entries[0].files.push({ ...b.entries[0].files[0], relative: b.entries[0].files[0].relative.toUpperCase() })]) {
    const b = structuredClone(bundle); change(b); assert.throws(() => validateBundle(b));
  }
  const home = await temp(t); await skill(home, '.claude/skills/private');
  await put(home, '.claude/skills/private/.env', 'ANYTHING=private');
  const scan = await scanCatalog({ home, versions });
  await assert.rejects(exportBundle(scan.items, [scan.items[0].id], true));
});
test('migration: stale preview, unknown host version and host-only skill never write', async t => {
  const { bundle } = await bundleFixture(t); const home = await temp(t);
  assert.ok((await planMigration(bundle, 'codex', { home, versions: {} })).blocked.length > 0);
  const plan = await planMigration(bundle, 'codex', { home, versions });
  await put(home, '.agents/skills/wind/SKILL.md', 'external');
  const store = new Store(path.join(home, 'private')); await store.init();
  const result = await applyPlan(plan, true, store); assert.ok(result.errors.length > 0);
  assert.equal(await fs.readFile(path.join(home, '.agents/skills/wind/SKILL.md'), 'utf8'), 'external');
});
const candidates = [{ id: 'known', name: 'vue-patterns', description: 'Vue开发', path: 'C:/private/path' }];
test('ai: no implicit billing, unknown IDs rejected, failures safely fall back', async () => {
  let calls = 0; const provider = async payload => { calls++; assert.ok(!JSON.stringify(payload).includes('private/path')); return { results: [{ id: 'known', reason: 'Vue开发' }] }; };
  assert.equal((await analyzeCandidates({ query: 'Vue', candidates, config: {} }, provider)).mode, 'offline'); assert.equal(calls, 0);
  const config = { protocol: 'openai', baseURL: 'https://example.com/v1', model: 'user-selected', key: 'private-key' };
  assert.equal((await analyzeCandidates({ query: 'Vue', candidates, config, consent: false }, provider)).mode, 'offline'); assert.equal(calls, 0);
  assert.equal((await analyzeCandidates({ query: 'Vue', candidates, config, consent: true }, provider)).mode, 'ai');
  assert.equal((await analyzeCandidates({ query: 'Vue', candidates, config, consent: true }, async () => ({ results: [{ id: 'forged', reason: 'x' }] }))).mode, 'offline');
  const failed = await analyzeCandidates({ query: 'Vue', candidates, config, consent: true }, async () => { throw new Error('401 private-key'); });
  assert.ok(!JSON.stringify(failed).includes('private-key'));
  assert.equal((await translateDescription({ id: 'known', description: 'test', hash: 'a', config, consent: true }, async () => ({ translation: '测试说明' }))).translation, '测试说明');
});
test('server: denies cross-site, wrong host, missing session and csrf, supports authorized query', async t => {
  const home = await temp(t); const store = new Store(path.join(home, 'private')); await store.init();
  const app = await createApp({ home, store, root: path.resolve(import.meta.dirname, '..'), versions, openBrowser: false });
  t.after(() => app.close()); const base = app.url;
  assert.equal((await fetch(base + '/api/state')).status, 401);
  assert.equal((await fetch(base + '/api/state', { headers: { Origin: 'https://evil.example' } })).status, 403);
  const wrongHost = await new Promise((resolve,reject)=>{const req=http.get(base+'/',{headers:{Host:'evil.example'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);});
  assert.equal(wrongHost,403);
  const boot = await fetch(base + '/bootstrap', { method: 'POST', body: new URLSearchParams({ token: app.bootstrapToken }), redirect: 'manual' });
  assert.equal(boot.status, 200);assert.match(boot.headers.get('content-type'),/text\/html/u);assert.match(await boot.text(),/<a href="\/">/u); const cookie = boot.headers.get('set-cookie').split(';')[0];
  const state = await fetch(base + '/api/state', { headers: { cookie } }); assert.equal(state.status, 200);
  const data = await state.json(); assert.ok(data.csrf);
  assert.equal((await fetch(base + '/api/recommend', { method: 'POST', headers: { cookie, Origin: base, 'Content-Type': 'application/json' }, body: '{"query":"test"}' })).status, 403);
  assert.equal((await fetch(base + '/api/recommend', { method: 'POST', headers: { cookie, Origin: base, 'Content-Type': 'application/json', 'X-CSRF-Token': data.csrf }, body: '{"query":"test"}' })).status, 200);
  assert.equal((await fetch(base + '/bootstrap', { method: 'POST', body: new URLSearchParams({ token: app.bootstrapToken }), redirect: 'manual' })).status, 403);
});
test('updater: verified side-by-side release and tamper rejection', async t => {
  const release = await temp(t); const destination = await temp(t);
  const bytes = Buffer.from('export {}'); await put(release, 'src/main.mjs', bytes);
  await put(release, 'release.json', JSON.stringify({ schemaVersion: 1, version: '1.1.0', dataVersion: 1, files: [{ relative: 'src/main.mjs', hash: sha256(bytes), size: bytes.length }] }));
  assert.equal((await inspectRelease(release)).version, '1.1.0');
  await stageRelease(release, destination, true, '1.0.0');
  assert.equal(JSON.parse(await fs.readFile(path.join(destination, 'active.json'), 'utf8')).version, '1.1.0');
  await fs.writeFile(path.join(release, 'src/main.mjs'), 'tampered'); await assert.rejects(inspectRelease(release));
});
