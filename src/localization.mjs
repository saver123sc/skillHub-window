
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { findNodeAtLocation, getNodeValue, parseTree } from 'jsonc-parser';
import { parseDocument, isScalar } from 'yaml';
import { parse as parseToml } from 'smol-toml';
import { assertInside, fail, plain, readBounded, safeRelative, sha256 } from './security.mjs';

const dictionary = new URL('../data/native-localization.zh-CN.json', import.meta.url);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const han = /\p{Script=Han}/u;
const scopes = {
  claude: /^\.claude\//u,
  codex: /^\.codex\//u,
  agy: /^\.gemini\//u,
  shared: /^\.agents\/skills\//u
};

function jsonFields(text, file) {
  const errors = [];
  const tree = parseTree(text, errors, { disallowComments: true });
  if (errors.length || tree?.type !== 'object') fail('PARSE', 'JSON 格式无法识别');
  const result = [];
  const add = (keys, field, hook) => {
    const node = findNodeAtLocation(tree, keys);
    if (node?.type === 'string') result.push({ keys, field, hook, value: node.value, start: node.offset, end: node.offset + node.length });
  };
  if (file.endsWith('/plugin.json')) {
    add(['description'], 'description');
    for (const field of ['shortDescription', 'longDescription']) add(['interface', field], 'interface.' + field);
    const userConfig = findNodeAtLocation(tree, ['userConfig']);
    if (userConfig?.type === 'object') for (const prop of userConfig.children) {
      const [key, value] = prop.children;
      if (!key || value?.type !== 'object') continue;
      for (const field of ['title', 'description']) add(['userConfig', key.value, field], 'userConfig.' + field, key.value);
    }
  } else if (file.endsWith('/marketplace.json')) {
    add(['metadata', 'description'], 'metadata.description');
    const plugins = findNodeAtLocation(tree, ['plugins']);
    if (plugins?.type === 'array') for (let i = 0; i < plugins.children.length; i++) {
      const name = findNodeAtLocation(tree, ['plugins', i, 'name']);
      if (name?.type === 'string') add(['plugins', i, 'description'], 'plugin.description', name.value);
    }
  } else {
    add(['description'], 'description');
    function visit(node, keys) {
      if (node.type === 'array') {
        node.children.forEach((child, index) => visit(child, [...keys, index]));
      } else if (node.type === 'object') {
        const id = findNodeAtLocation(tree, [...keys, 'id']);
        if (id?.type === 'string') add([...keys, 'description'], 'description', id.value);
        for (const prop of node.children) {
          const [key, child] = prop.children;
          if (child && ['array', 'object'].includes(child.type)) visit(child, [...keys, key.value]);
        }
      }
    }
    for (const key of ['entries', 'hooks']) {
      const section = findNodeAtLocation(tree, [key]);
      if (section) visit(section, [key]);
    }
  }
  for (const prop of tree.children) {
    if (prop.children.length !== 2) fail('PARSE', 'JSON 字段不完整');
  }
  return { fields: result, value: getNodeValue(tree) };
}

function yamlFields(text, file) {
  const markdown = file.endsWith('/SKILL.md');
  const front = markdown ? text.match(/^(---[ \t]*\r?\n)([\s\S]*?\r?\n)---[ \t]*(?=\r?\n|$)/u) : null;
  if (markdown && !front) fail('PARSE', '找不到技能前置信息');
  const offset = front?.[1].length ?? 0;
  const doc = parseDocument(front?.[2] ?? text);
  if (doc.errors.length) fail('PARSE', 'YAML 格式无法识别');
  const value = doc.toJS({ maxAliasCount: 10 });
  if (!plain(value)) fail('PARSE', 'YAML 必须是映射');
  const targets = markdown
    ? [['description', ['description']], ['short-description', ['metadata', 'short-description']]]
    : [['short_description', ['interface', 'short_description']]];
  const fields = [];
  for (const [field, keys] of targets) {
    const node = doc.getIn(keys, true);
    if (!isScalar(node) || typeof node.value !== 'string' || !node.range || node.anchor || node.tag) continue;
    const [start, end] = node.range.map(index => index + offset);
    const original = text.slice(start, end);
    const headerComment = /^[-|>][^\r\n]*?([ \t]+#[^\r\n]*)\r?\n/u.exec(original)?.[1] ?? '';
    const trailingNewline = /\r?\n$/u.exec(original)?.[0] ?? '';
    fields.push({ keys, field, value: node.value, start, end, suffix: headerComment + trailingNewline });
  }
  return { fields, value };
}

function rewrite(text, fields, file, rules, count, review) {
  const updates = [];
  for (const field of fields) {
    const candidates = rules.filter(rule => rule.field === field.field && rule.hook === field.hook);
    const matched = candidates.find(rule => field.value.trim() === rule.original.trim());
    if (matched && field.value !== matched.zh) {
      updates.push({ ...field, zh: matched.zh });
      count.ready++;
    } else if (candidates.some(rule => rule.zh === field.value) || han.test(field.value)) {
      count.chinese++;
    } else if (candidates.length || field.field === 'description' || field.field === 'short_description') {
      review.push({ file, field: field.hook || field.field, reason: candidates.length ? '原文已变化' : '尚无对应译文' });
    }
  }
  for (const rule of rules) {
    if (!fields.some(field => field.field === rule.field && field.hook === rule.hook)) {
      if (!review.some(row => row.file === file && row.field === (rule.hook || rule.field))) {
        review.push({ file, field: rule.hook || rule.field, reason: '说明字段找不到或格式已变化' });
      }
    }
  }
  let next = text;
  for (const field of updates.sort((a, b) => b.start - a.start)) {
    next = next.slice(0, field.start) + JSON.stringify(field.zh) + (field.suffix ?? '') + next.slice(field.end);
  }
  return { next, updates };
}

function repairLegacyDescription(text, file, rules) {
  if (file !== '.gemini/antigravity/builtin/skills/native_swarm_coordination/SKILL.md') return text;
  const broken = /^(---\r?\nname: swarm\r?\ndescription:[ \t]+)("[^\r\n]*")(?=\r?\n[ \t]+\()/u.exec(text);
  if (!broken) return text;
  const chinese = JSON.parse(broken[2]);
  const candidate = broken[1] + '>-' + text.slice(broken[0].length);
  const original = yamlFields(candidate, file).value.description;
  return rules.some(rule => rule.original === original && rule.zh === chinese) ? candidate : text;
}

function rewriteMcp(text, descriptions, count, review, file) {
  const config = parseToml(text);
  const names = Object.keys(config.mcp_servers ?? {});
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/(?<=\n)/u);
  const found = new Set();
  for (let i = lines.length - 1; i >= 0; i--) {
    const name = /^\s*\[mcp_servers\.(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))\]\s*(?:#.*)?$/u.exec(lines[i].trimEnd())?.slice(1).find(Boolean);
    if (!name || !names.includes(name) || !Object.hasOwn(descriptions, name)) continue;
    found.add(name);
    const expected = '# 用途：' + descriptions[name];
    const comment = lines[i - 1]?.trim();
    if (comment === expected || (/^#\s*用途[:：]/u.test(comment ?? '') && han.test(comment))) {
      count.chinese++;
    } else if (/^#\s*用途[:：]/u.test(comment ?? '')) {
      review.push({ file, field: name, reason: '已有用途备注，需复核' });
    } else {
      lines.splice(i, 0, expected + (/\r?\n$/u.exec(lines[i])?.[0] ?? eol));
      count.ready++;
    }
  }
  for (const name of names) if (Object.hasOwn(descriptions, name) && !found.has(name)) {
    review.push({ file, field: name, reason: '连接器未使用独立配置段' });
  }
  const next = lines.join('');
  if (!isDeepStrictEqual(parseToml(next), config)) fail('PARSE', 'MCP 配置结构发生变化');
  return next;
}

export async function planLocalization({ home, scope = 'all' }) {
  if (scope !== 'all' && !Object.hasOwn(scopes, scope)) fail('HOST', '请选择可用的汉化范围');
  const { files, namedSkills, codexMcp } = JSON.parse(await fs.readFile(dictionary, 'utf8'));
  const plan = { id: randomUUID(), host: scope, operations: [], blocked: [], conflicts: [], pending: [], used: false };
  const report = { ready: 0, chinese: 0, missing: 0, review: [] };
  const selected = file => scope === 'all' || scopes[scope].test(file);
  const targets = new Map();
  const versions = new Map();

  async function resolveVersion(file) {
    const [base, rest] = file.split('/@version/');
    if (!rest) return file;
    if (!versions.has(base)) {
      const dir = await assertInside(home, path.join(home, safeRelative(base)));
      try {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        const newest = entries.filter(entry => entry.isDirectory() && /^\d[\w.-]*$/u.test(entry.name))
          .map(entry => entry.name).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
        versions.set(base, newest);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        versions.set(base, undefined);
      }
    }
    const version = versions.get(base);
    return version ? base + '/' + version + '/' + rest : null;
  }

  async function addTarget(file, rules, optional = false) {
    try {
      const latest = await resolveVersion(file);
      if (!latest) {
        if (!optional) report.missing++;
        return;
      }
      const entry = targets.get(latest) ?? { rules: [], optional: true };
      entry.rules.push(...rules);
      entry.optional &&= optional;
      targets.set(latest, entry);
    } catch {
      report.review.push({ file: path.join(home, file), reason: '无法读取插件版本目录' });
    }
  }
  for (const [file, rules] of Object.entries(files)) if (selected(file)) {
    const sharedDriver = '.agents/skills/cua-driver/SKILL.md';
    if (file !== sharedDriver) {
      await addTarget(file, rules);
      continue;
    }
    const alias = path.join(home, '.agents/skills/cua-driver');
    if (await fs.realpath(alias).catch(() => null) === path.join(home, '.cua-driver/skills/cua-driver')) {
      await addTarget('.cua-driver/skills/cua-driver/SKILL.md', rules);
    } else {
      await addTarget(file, rules);
    }
  }

  const packRoots = [
    ...Object.keys(files).filter(file => file.includes('/@version/') && /\.codex-plugin\/plugin\.json$/u.test(file))
      .map(file => file.replace('/.codex-plugin/plugin.json', '/skills')),
    ...Object.keys(files).filter(file => file.includes('/@version/') && /\.claude-plugin\/plugin\.json$/u.test(file))
      .map(file => file.replace('/.claude-plugin/plugin.json', '/skills')),
    ...Object.keys(namedSkills).map(pack => '.gemini/config/plugins/' + pack + '/skills'),
    '.claude/skills',
    '.codex/plugins/cache/ecc/ecc/@version/.codex-plugin/migrated-command-skills',
    '.codex/skills/.system',
    '.gemini/antigravity/builtin/skills',
    '.gemini/antigravity-cli/builtin/skills'
  ];
  let visited = 0;
  async function scanSkills(dir, names, depth = 0) {
    if (++visited > 4000 || depth > 6) fail('LIMIT', '技能目录扫描达到上限');
    let children;
    try {
      children = await fs.readdir(await assertInside(home, path.join(home, safeRelative(dir))), { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (children.some(entry => entry.isFile() && entry.name === 'SKILL.md')) {
      const name = dir.split('/').at(-1);
      const rules = Object.hasOwn(names, name) ? names[name] : [];
      await addTarget(dir + '/SKILL.md', rules.filter(rule => rule.field === 'description'), true);
      const short = rules.filter(rule => rule.field === 'short_description');
      if (short.length) await addTarget(dir + '/agents/openai.yaml', short, true);
      return;
    }
    for (const child of children) if (child.isDirectory() && /^[\w.-]+$/u.test(child.name) && !child.name.startsWith('.') && child.name !== 'node_modules') {
      await scanSkills(dir + '/' + child.name, names, depth + 1);
    }
  }
  for (const root of new Set(packRoots)) if (selected(root)) {
    try {
      const resolved = await resolveVersion(root);
      const pack = root.match(/\/(?:cache\/[^/]+|config\/plugins)\/([^/]+)\//u)?.[1];
      if (resolved) await scanSkills(resolved, namedSkills[pack] ?? {});
    } catch {
      report.review.push({ file: path.join(home, root), reason: '技能目录无法完整扫描' });
    }
  }

  const mcpFile = '.codex/config.toml';
  if (selected(mcpFile)) await addTarget(mcpFile, []);
  for (const [file, { rules, optional }] of targets) {
    const count = { ready: 0, chinese: 0 };
    const review = [];
    const target = path.join(home, safeRelative(file));
    try {
      await assertInside(home, target);
      const bytes = await readBounded(target, 2 * 1024 ** 2);
      const decoded = utf8.decode(bytes);
      const text = decoded.replace(/^\uFEFF/u, '');
      const parseFields = file.endsWith('.json') ? jsonFields : yamlFields;
      let next;
      if (file === mcpFile) {
        next = rewriteMcp(text, codexMcp, count, review, target);
      } else {
        const input = repairLegacyDescription(text, file, rules);
        const before = parseFields(input, file);
        const result = rewrite(input, before.fields, target, rules, count, review);
        next = result.next;
        if (result.updates.length) {
          // Replace the expected values in the parsed structure, then verify the entire structure.
          for (const { keys, zh } of result.updates) {
            const parent = keys.slice(0, -1).reduce((obj, key) => obj[key], before.value);
            parent[keys.at(-1)] = zh;
          }
          if (!isDeepStrictEqual(parseFields(next, file).value, before.value)) fail('PARSE', '译文写入校验失败');
        }
      }
      if (next !== text) {
        const updated = Buffer.from((decoded.startsWith('\uFEFF') ? '\uFEFF' : '') + next);
        plan.operations.push({ target, root: home, bytes: updated, expectedHash: sha256(bytes), hash: sha256(updated), fields: count.ready });
      }
      report.ready += count.ready;
      report.chinese += count.chinese;
      report.review.push(...review);
    } catch (error) {
      if (error.code === 'ENOENT') {
        if (!optional) report.missing++;
      } else report.review.push({ file: target, reason: '文件无法安全读取或格式无法识别' });
    }
  }
  return { plan, report };
}
