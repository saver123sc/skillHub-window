
import fs from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { containsSecret, safeRelative } from '../src/security.mjs';

const [sourceDir, backupName = 'ui-descriptions-backup-2026-12-10.json'] = process.argv.slice(2);
if (!sourceDir || path.basename(backupName) !== backupName) throw new Error('请指定本地译文目录和可选的备份文件名');
async function read(name) {
  return JSON.parse((await fs.readFile(path.join(sourceDir, name), 'utf8')).replace(/^\uFEFF/u, ''));
}
const all = await read('all-clients-skills.zh-CN.json');
const { changes } = await read(backupName);
const named = await read('hallmark-superpowers-matt-pocock.zh-CN.json');
const ecc = await read('ecc-ponytail.zh-CN.json');
const files = {};

function relative(input) {
  const value = input.replaceAll('\\', '/');
  const start = value.search(/(?:^|\/)\.(?:agents|claude|codex|gemini)(?=\/)/u);
  if (start < 0) return null;
  return safeRelative(value.slice(start).replace(/^\//u, ''))
    .replace(/^(\.claude\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\//u, '$1/@version/')
    .replace(/^(\.codex\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\//u, '$1/@version/');
}
function add(file, field, original, zh, hook) {
  if (!file || typeof original !== 'string' || typeof zh !== 'string' || original === zh || !/\p{Script=Han}/u.test(zh)) return;
  if (containsSecret(original) || containsSecret(zh)) throw new Error('译文记录可能含凭证：' + file);
  const rules = files[file] ??= [];
  const prior = rules.find(rule => rule.field === field && rule.original === original && rule.hook === hook);
  if (prior) prior.zh = zh;
  else rules.push({ field, original, zh, ...(hook ? { hook } : {}) });
}
for (const row of all.entries) {
  const file = relative(row.file);
  add(file, 'description', row.originalDescription, row.descriptionZh);
  if (file?.startsWith('.gemini/antigravity/builtin/skills/')) {
    add(file.replace('/antigravity/', '/antigravity-cli/'), 'description', row.originalDescription, row.descriptionZh);
  }
}
for (const row of all.pluginDescriptions) add(relative(row.file), row.field, row.originalDescription, row.descriptionZh);
for (const row of all.hookDescriptions) {
  add(relative(row.file), 'description', row.originalDescription, row.descriptionZh,
    row.hook === 'Codex Hook configuration' ? undefined : row.hook);
}
for (const row of changes) {
  const original = row.field === 'short_description' ? parse(row.original) : row.original;
  add(relative(row.path), row.field, original, row.zh);
}
for (const [file, fields] of Object.entries(named.originalPluginDescriptions)) {
  const rel = relative(file);
  if (!rel) continue;
  const plugin = rel.match(/\/(?:cache\/[^/]+\/|plugins\/)([^/]+)\//u)?.[1]
    ?? rel.match(/\/config\/plugins\/([^/]+)\//u)?.[1];
  add(rel, 'description', fields.description, named.translations.plugins[plugin]);
}
const namedSkills = {};
for (const [plugin, originals] of Object.entries(named.originalSkillDescriptions)) {
  namedSkills[plugin] = {};
  for (const [skill, original] of Object.entries(originals)) {
    const [description, short] = named.translations.skills[plugin][skill] ?? [];
    const rules = [];
    for (const value of original.descriptions ?? []) if (description) rules.push({ field: 'description', original: value, zh: description });
    for (const value of original.short_descriptions ?? []) if (short) rules.push({ field: 'short_description', original: value, zh: short });
    if (rules.length) namedSkills[plugin][skill] = rules;
  }
}
for (const [original, zh] of Object.entries(ecc.translations)) {
  const label = ecc.labels[original]?.match(/^(ecc|ponytail)\/([\w-]+)$/u);
  if (!label || containsSecret(original) || containsSecret(zh)) continue;
  const [, plugin, skill] = label;
  const skills = namedSkills[plugin] ??= {};
  (skills[skill] ??= []).push({ field: 'description', original, zh });
}
const codexMcp = {
  node_repl: '长期运行的 JavaScript/Node.js 工作区，可保留会话变量并运行脚本。',
  codegraph: '查询代码符号、调用关系和影响范围，帮助理解已建立索引的代码库。',
  'magpie-memory': '本机持久记忆服务，用于跨会话查询、读取和保存用户偏好与项目背景。',
  'agy-fast': '快速代码工具，支持批量搜索、多处编辑、按符号读取和并发检查。',
  'craft-anything': '分析已发布的程序、应用、固件和网页包等，用证据支撑结论并指导重建；由 Craft Anything 提供。',
  'chrome-devtools': '通过 Chrome DevTools 检查网页、控制台和网络状态。'
};
const overrides = JSON.parse(await fs.readFile(new URL('../data/native-localization-overrides.zh-CN.json', import.meta.url), 'utf8'));
for (const [file, rules] of Object.entries(overrides)) {
  for (const rule of rules) add(safeRelative(file), rule.field, rule.original, rule.zh);
}
const output = new URL('../data/native-localization.zh-CN.json', import.meta.url);
await fs.writeFile(output, JSON.stringify({ files, namedSkills, codexMcp }, null, 2) + '\n');
console.log('明确路径 ' + Object.keys(files).length + ' 个，套件 ' + Object.keys(namedSkills).length + ' 个。');
