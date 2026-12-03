import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertInside, exists, fail, readBounded, safeRelative, sha256 } from './security.mjs';
const exec = promisify(execFile);
export async function privateDirectory(dir) {
  await assertInside(dir, dir); await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    const { stdout } = await exec(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true });
    const sid = stdout.match(/S-1-\d+(?:-\d+)+/u)?.[0];
    if (!sid) fail('ACL', '无法确定当前用户安全标识');
    await exec('icacls.exe', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`], { windowsHide: true });
  } else await fs.chmod(dir, 0o700);
}
export async function atomicWrite(file, bytes, { createOnly=false }={}) {
  const temp = path.join(path.dirname(file), '.skillhub-' + randomUUID());
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    // Linking a complete temp file atomically creates the target without replacing a concurrent file.
    if(createOnly)await fs.link(temp,file);else await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}
export class Store {
  constructor(dir) { this.dir = path.resolve(dir); this.busy = false; }
  async init() { await privateDirectory(this.dir); await fs.mkdir(path.join(this.dir, 'backups'), { recursive: true }); }
  file(name) { if (!/^[a-z][a-z0-9-]{0,64}$/u.test(name)) fail('NAME', '数据名称不合法'); return path.join(this.dir, name + '.json'); }
  async read(name, fallback) {
    const file = this.file(name); if (!await exists(file)) return fallback;
    const data = JSON.parse((await readBounded(file, 32 * 1024 ** 2)).toString('utf8'));
    if (data.schemaVersion !== 1) fail('SCHEMA', '数据版本不支持，请保留原文件并升级工具');
    return data.value;
  }
  async write(name, value) {
    const file = this.file(name); if (await exists(file)) await this.read(name);
    await atomicWrite(file, JSON.stringify({ schemaVersion: 1, value }, null, 2));
  }
  async exclusive(action) {
    if (this.busy) fail('BUSY', '已有写入正在执行，请稍后重试');
    this.busy = true; try { return await action(); } finally { this.busy = false; }
  }
  async recordWrite(file, bytes, expectedHash, allowedRoot) {
    await assertInside(allowedRoot, file);
    const before = await exists(file) ? await readBounded(file) : null;
    if ((before === null ? null : sha256(before)) !== expectedHash) fail('CHANGED', '目标已在预览后变动，请重新生成计划');
    const id = randomUUID(); const entry = { id, file, root: allowedRoot, beforeHash: expectedHash, afterHash: sha256(bytes), createdAt: new Date().toISOString(), state: 'prepared' };
    if (before !== null) await fs.writeFile(path.join(this.dir, 'backups', id), before, { flag: 'wx', mode: 0o600 });
    const journal = await this.read('journal', []); journal.push(entry); await this.write('journal', journal);
    await fs.mkdir(path.dirname(file), { recursive: true }); await assertInside(allowedRoot, file);
    const current = await exists(file) ? sha256(await readBounded(file)) : null;
    if (current !== expectedHash) fail('CHANGED', '目标已变动，停止写入');
    await atomicWrite(file, bytes, {createOnly:expectedHash===null});
    entry.state = 'applied'; await this.write('journal', journal); return entry;
  }
  async restore(id) {
    return this.exclusive(async () => {
      const journal = await this.read('journal', []); const entry = journal.find(e => e.id === id);
      if (!entry || !['applied','prepared'].includes(entry.state)) fail('RESTORE', '没有可恢复的写入记录');
      await assertInside(entry.root, entry.file);
      if (!await exists(entry.file) || sha256(await readBounded(entry.file)) !== entry.afterHash) fail('CHANGED', '文件在操作后有变化，不能自动恢复');
      if (entry.beforeHash === null) await fs.unlink(entry.file);
      else {
        const before = await readBounded(path.join(this.dir, 'backups', id));
        if (sha256(before) !== entry.beforeHash) fail('HASH', '备份校验失败');
        await atomicWrite(entry.file, before);
      }
      entry.state = 'restored'; await this.write('journal', journal); return { id, state: entry.state };
    });
  }
}
