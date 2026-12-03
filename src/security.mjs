import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
export const LIMITS = Object.freeze({ maxFiles: 10000, maxFile: 16 * 1024 ** 2, maxTotal: 128 * 1024 ** 2 });
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function fail(code, message) { throw Object.assign(new Error(message), { code }); }
export function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
export function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\\:\u0000-\u001f<>"|?*]/u.test(value)) fail('PATH', '资源路径不安全');
  const parts = value.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[. ]$/u.test(p) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(p))) fail('PATH', '资源路径包含 Windows 保留名称或别名');
  return parts.join('/');
}
export async function exists(file) { try { await fs.lstat(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
export async function assertInside(root, target) {
  root = path.resolve(root); target = path.resolve(target);
  const relative = path.relative(root, target);
  if (relative && (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative))) fail('PATH', '目标超出已批准目录');
  let current = root; const roots = [];
  for (let p = root; ; p = path.dirname(p)) { roots.unshift(p); if (path.dirname(p) === p) break; }
  for (const p of [...roots, ...relative.split(path.sep).filter(Boolean).map(part => current = path.join(current, part))]) {
    try { if ((await fs.lstat(p)).isSymbolicLink()) fail('LINK', '不允许符号链接或 junction'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return target;
}
export async function readBounded(file, max = LIMITS.maxFile) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > max || stat.nlink > 1) fail('LIMIT', '文件类型或大小不允许');
  const data = await fs.readFile(file);
  if (data.length > max) fail('LIMIT', '文件超过大小限制'); return data;
}
export async function walkFiles(root, limits = {}) {
  limits = { ...LIMITS, ...limits }; await assertInside(root, root);
  const result = []; const names = new Set(); let total = 0;
  async function visit(dir, prefix = '') {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = safeRelative(prefix + entry.name); const file = path.join(dir, entry.name);
      const key = relative.normalize('NFC').toLowerCase();
      if (names.has(key)) fail('COLLISION', '资源包含路径冲突'); names.add(key);
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink()) fail('LINK', '资源包含链接，已停止读取');
      if (stat.isDirectory()) await visit(file, relative + '/');
      else {
        const bytes = await readBounded(file, limits.maxFile); total += bytes.length;
        if (result.length >= limits.maxFiles || total > limits.maxTotal) fail('LIMIT', '资源数量或总大小超限');
        result.push({ relative, bytes });
      }
    }
  }
  await visit(root); return result;
}
export function containsSecret(value) {
  const s = Buffer.isBuffer(value) ? value.toString('utf8') : String(value ?? '');
  return /(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:Bearer|Basic)\s+[A-Za-z0-9+/_.=-]{12,}|https?:\/\/[^\s/:]+:[^\s/@]+@|(?:pass(?:word|wd)|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|--token)["']?\s*[=:]\s*["']?(?!\$\{|<|\[|process\.env|os\.environ|config\.key\b)[A-Za-z0-9_+/.=-]+)/iu.test(s);
}
export function sensitiveResource(relative) {
  return /(?:^|\/)(?:\.env(?:\..*)?|\.ssh|\.t3|secrets?|credentials?(?:\.[^/]*)?|auth\.json|cookies?(?:\.[^/]*)?|id_(?:rsa|dsa|ecdsa|ed25519))(?:\/|$)|\.(?:pfx|p12|pem|key|kdbx)$/iu.test(relative);
}
export function safeText(value, max = 20000) {
  let text = String(value ?? '').slice(0, max);
  text = text.replace(/(?:\b[A-Z]:[\\/]|\\\\)[^\s"'<>]+/gi, '[本机路径]').replace(/(?:sk-(?:ant-)?[A-Za-z0-9_-]{12,}|Bearer\s+\S+)/gi, '[凭证已隐藏]');
  return containsSecret(text) ? '[说明可能包含敏感信息，未发送]' : text;
}
export function idFor(...parts) { return sha256(Buffer.from(parts.join('\0'))).slice(0, 24); }
export function requireConsent(value) { if (value !== true) fail('CONSENT', '请先查看预览并明确确认此操作'); }
