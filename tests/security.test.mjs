import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { safeRelative, walkFiles, sha256, assertInside, containsSecret } from '../src/security.mjs';
import { Store } from '../src/store.mjs';

async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skillhub-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('security: reject Windows escape, alias and device paths', () => {
  for (const value of ['../x', 'C:/x', 'a:token', 'CON.txt', '//server/x', 'a\\b', 'a./b', 'a /b', '/x', 'a//b', 'aux', 'COM1.dat', 'x\u0000y']) {
    assert.throws(() => safeRelative(value), undefined, value);
  }
  assert.equal(safeRelative('参考/中文.md'), '参考/中文.md');
  assert.equal(sha256(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('security: bounded traversal rejects junction escape', async t => {
  const root = await temporary(t); const outside = await temporary(t);
  await fs.writeFile(path.join(root, '正常.txt'), 'hello');
  assert.equal((await walkFiles(root))[0].relative, '正常.txt');
  await assert.rejects(walkFiles(root, { maxFile: 2 }));
  await fs.symlink(outside, path.join(root, 'jump'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(walkFiles(root));
  await assert.rejects(assertInside(root, path.join(root, 'jump', 'escape.txt')));
});
test('security: detects resource credentials but not environment references', () => {
  assert.equal(containsSecret('token=sk-ant-api03-abcdefghijklmnopqrstuvwx'), true);
  assert.equal(containsSecret('Authorization: Bearer abcdefghijklmnopqrstuvwxyz'), true);
  assert.equal(containsSecret('-----BEGIN PRIVATE KEY-----'), true);
  assert.equal(containsSecret('export API_KEY=${MY_API_KEY}'), false);
  assert.equal(containsSecret('apiKey:config.key'), false);
});
test('store: optimistic writes, backup, safe recovery and duplicate recovery', async t => {
  const root = await temporary(t); const store = new Store(path.join(root, 'private'));
  await store.init();
  const file = path.join(root, 'target', '配置.json'); await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, 'original');
  await assert.rejects(store.recordWrite(file, Buffer.from('new'), 'wrong', root));
  assert.equal(await fs.readFile(file, 'utf8'), 'original');
  const entry = await store.recordWrite(file, Buffer.from('new'), sha256(Buffer.from('original')), root);
  await fs.writeFile(file, 'someone else');
  await assert.rejects(store.restore(entry.id));
  await fs.writeFile(file, 'new'); await store.restore(entry.id);
  assert.equal(await fs.readFile(file, 'utf8'), 'original');
  await assert.rejects(store.restore(entry.id));
});
test('store: unknown data schema is not overwritten', async t => {
  const dir = await temporary(t); const store = new Store(dir); await store.init();
  await fs.writeFile(path.join(dir, 'settings.json'), '{"schemaVersion":999,"privateData":true}');
  await assert.rejects(store.read('settings', {}));
  assert.match(await fs.readFile(path.join(dir, 'settings.json'), 'utf8'), /privateData/);
});
