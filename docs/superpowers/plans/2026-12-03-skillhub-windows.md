# SkillHub Windows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付可复制到其他 Windows 机器启动的中文技能管理网页，支持离线推荐、可选 AI、三端扫描、迁移补齐和持续升级。

**Architecture:** 独立本机 HTTP 服务与无前端构建依赖的 HTML/CSS/JS。三端配置分别解析和局部修改，迁移执行前必须有预览、确认、旧哈希校验和备份；用户数据与程序分离。

**Tech Stack:** Node.js 26.14.0 Windows x64、node:test、yaml 2.9.1、jsonc-parser 3.3.1、smol-toml 1.9.1；可选 OpenAI SDK 7.69.0 与 Anthropic SDK 1.16.0。

**Spec:** `工具手册/设计方案/2026-12-03-skillhub-windows-design.md`，用户于 2026-12-03 授权按此开发。

## Global Constraints

- 工程独立放置在“工具手册/SkillHub-Windows”，不改中广核前后端业务代码。不在用户未要求时提交 Git、推送或发布。
- 第一版为 Windows x64 便携文件夹，以当前 Windows 11 环境验收。
- 服务仅监听 127.0.0.1；数据默认在 `%LOCALAPPDATA%\SkillHubWindows\data`，不可硬编码用户名。
- 第一版采用便携迁移包补齐，不实现云端账户、机器常驻互联或无人值守双向覆盖。
- 默认不覆盖、不删除目标内容；扫描、预览不得运行技能脚本、连接器、hooks 或安装命令。
- 不迁移凭证、不做未授权付费调用；未知客户端版本或配置只读降级。
- 中文说明独立存储，不改变调用标识；许可不明资源不随发布包分发。
- 采用本会话 native 执行，控制代理成本；测试完成后做必要的独立审查，不自动 Git 提交。

## Review Focus

1. Windows 大小写、UNC、设备名、ADS、junction 和链接逃逸：Task 1/4 必须拒绝。
2. JSONC 注释、TOML 无关表、非 ASCII 名称及禁用插件：Task 2/4 不得丢失或误报已加载。
3. 凭证藏在 args、URL、headers 或普通资源：Task 4 必须脱敏或拒绝导出。
4. 预览后外部修改、重复导入和部分失败：Task 1/4/7 不覆盖新数据、不产生重复项，保留恢复证据。
5. AI 401/超时/伪造 ID、无网络和跨站本机 API 请求：Task 5/6 安全失败，不泄漏 Key。

---

## File Structure

- `src/security.mjs`：哈希、安全路径、资源限额、无链接文件遍历与敏感内容检查。
- `src/store.mjs`：用户设置、译文、诊断、写入备份、journal 和恢复。
- `src/adapters.mjs`：三端路径/版本、JSONC/TOML/YAML 解析、连接器脱敏模板与局部添加。
- `src/catalog.mjs`：技能、插件、连接器的只读扫描、来源身份及状态。
- `src/recommend.mjs`：离线分词、任务同义词与排序。
- `src/migration.mjs`：有大小上限的 JSON/base64 迁移包、差异计划和确认应用。
- `src/providers/openai.mjs`、`anthropic.mjs`、`src/ai.mjs`：独立协议适配、脱敏与结果校验。
- `src/updater.mjs`：本地发布目录校验、版本旁装和回退指针。
- `src/server.mjs`、`main.mjs`、`bootstrap.mjs`：同源会话、HTTP API、本机启动与版本选择。
- `public/index.html`、`app.js`、`styles.css`：中文推荐、清单、迁移、译文、备份及设置界面。
- `data/seed.json`、`support-matrix.json`：许可审核后的说明和已验证版本。
- `scripts/build-seed.mjs`、`package.mjs`：整理说明索引、构建完整便携发布物和 hash 清单。
- `tests/*.test.mjs`：脱敏 fixtures 和临时目录测试，不写真实客户端配置。
- `runtime/node.exe`、`runtime/LICENSE`：固定版本、来源与 SHA256 已核验的官方运行时。
- `启动.cmd`、`回退版本.cmd`：Windows 入口。
- `README.md`、`CHANGELOG.md`、`docs/验收记录.md`：中文使用、维护和真实验证状态。

## Task 1: 安全基础与存储

**Files:** package/lock、security.mjs、store.mjs、tests/security.test.mjs、store.test.mjs。

**Interfaces:** `sha256(bytes)`；`safeRelative(name)`；`walkFiles(root,limits)` 返回 relative/bytes；`Store(dataDir)` 提供 read/write/recordWrite/restore。

- [ ] 先写失败测试：拒绝 `../x`、`C:/x`、`a:token`、`CON.txt`、UNC、尾点/尾空格；合法中文相对路径通过；junction 不可逃逸。
- [ ] `npm test` 确认缺模块失败。
- [ ] 实现有界遍历、hash、原子文件写入和 schemaVersion=1 数据；未知格式版本拒绝写入。
- [ ] 增加旧 hash 不符拒绝、备份恢复成功、后续人工修改阻止恢复的测试。
- [ ] 全套测试通过后继续；不提交 Git。

## Task 2: 三端适配与只读扫描

**Files:** adapters.mjs、catalog.mjs、support-matrix.json、tests/catalog.test.mjs。

**Interfaces:** `scanCatalog({home,workspaces,extraRoots,seed,translations}) -> {items,issues,clients,scannedAt}`；item 含 id/kind/host/scope/source/path/name/invocation/description/zh/hash/status/license/transferable。`readConnectorConfig(host,text)`、`appendConnector(host,text,name,template)`。

- [ ] 先写三端用户/工作区技能、层级插件、禁用插件、同名异源、错误 YAML、JSONC 与 TOML fixtures；运行确认失败。
- [ ] 实现仅当前用户标准目录和显式根目录扫描；错误与缺目录区分，不将发现文件说成已加载。
- [ ] 只读探测本机原生 exe 或安装包版本，固化对应支持记录；未知版本仅允许只读。
- [ ] JSONC 使用成熟编辑 API 局部添加；TOML 仅追加不存在的 MCP table，保留原文，重复和不识别结构拒绝。
- [ ] 断言原注释、无关字段、非 ASCII 名称和来源身份均保留；全套 `npm test`。

## Task 3: 离线推荐、说明索引与译文

**Files:** recommend.mjs、build-seed.mjs、seed.json、tests/recommend.test.mjs。

**Interfaces:** `recommend(items,query,{host,installedOnly,limit=5}) -> [{item,score,reasons}]`；译文按来源 hash 保存。

- [ ] 先写测试：测风塔缺测、ERA5 风向、Vue 重构、乱码空结果、按客户端过滤、排序稳定。
- [ ] 实现任务词与同义词检索、名称/用途加权、相关性门槛；不得伪装概率或强凑五项。
- [ ] 审核旧 538 索引的许可，只随包携带可分发说明；其他项仅安全标识和来源状态，不能声称可离线安装。
- [ ] 译文独立保存，来源变动标待复核，新技能无翻译时仍可搜原文；全套测试。

## Task 4: 迁移、连接器与恢复

**Files:** migration.mjs、扩展 store/adapters、tests/migration.test.mjs。

**Interfaces:** `exportBundle(items,ids,consent)`；`validateBundle(bundle)`；`planMigration(bundle,host,context)` 返回 id/operations/conflicts/blocked；`applyPlan(id,confirmation)`。计划与可信目标仅存服务端。

- [ ] 写失败测试：双用户目录完整资源迁移、重复导入、同名冲突、缺许可、宿主占位/脚本不兼容、越界路径、hash 错误与敏感资源。
- [ ] 使用 schemaVersion=1 JSON/base64 迁移格式；最多 10,000 文件，单文件 16 MiB、总资源 128 MiB、HTTP 导入 192 MiB；不增加 ZIP 解压攻击面。
- [ ] 连接器采用结构白名单与待重新填写占位，args/headers/env/URL 均检查；重新配置前仅保存为待办，不启动进程。
- [ ] 目标必须映射到明确 host 及选定工作区/用户范围；预览后再次核验旧 hash；逐步备份/journal 并报告部分失败。
- [ ] 无已验证原生插件安装适配时提供来源与受控手动指引，不复制残缺插件冒充安装，也不执行未审查命令。
- [ ] 全套测试覆盖注释保留、幂等、数据不覆盖与恢复冲突。

## Task 5: 可选 AI 与辅助翻译

**Files:** ai.mjs、providers/*.mjs、tests/ai.test.mjs。

**Interfaces:** `analyzeCandidates({query,candidates,config,consent},provider?)`；`translateDescription({id,description,hash,config,consent})`。

- [ ] 先测试无配置不联网、未同意不发送、合法排序、未知/重复候选 ID 拒绝、401/超时脱敏回退。
- [ ] 阅读已锁定官方 SDK 的 README/类型后实现两个独立协议；模型由用户填写，不猜模型、不静默跨服务商回退。
- [ ] 发送候选只含 id/name/脱敏说明；用户可预览，远程仅 HTTPS、本机 HTTP 限回环，禁自动重定向。
- [ ] Key 仅内存或显式环境变量，绝不存盘；翻译与排序都要明确操作/计费前确认；全套模拟测试，不做真实付费调用。

## Task 6: 中文网页与授权服务

**Files:** server.mjs、main.mjs、bootstrap.mjs、public/*、启动.cmd、tests/server.test.mjs。

**Interfaces:** `createApp(context)` 返回 server/session；API 验证 Host、Origin、session 与写确认；绑定 127.0.0.1 随机端口。

- [ ] 先写缺令牌、跨站/坏 Host、超限正文、静态路径逃逸、错误信息脱敏的 HTTP 测试。
- [ ] 使用当前 Windows 用户私有的一次性本地 HTML POST 引导；令牌不放 URL/日志；HttpOnly SameSite cookie 和 CSRF 值保护后续请求。
- [ ] 网页实现推荐、目录选择/导出、导入差异确认、译文编辑、备份恢复、AI 设置与更新；不可信内容使用 textContent。
- [ ] 写入和网络均由单独明确点击触发；刷新不重复应用计划；离线/AI、待授权、需要重启、未知状态清楚可见。
- [ ] 全套测试通过；不宣称自动接管 T3 原生会话。

## Task 7: 便携发布与升级

**Files:** updater.mjs、package.mjs、回退版本.cmd、tests/updater.test.mjs。

**Interfaces:** `inspectRelease(directory)`；`stageRelease(directory,confirmation)`；`activateRelease(version)`；bootstrap 只读取严格版本号指针。

- [ ] 先测试损坏 hash、缺文件、未知数据版本、降级、目录逃逸、已有版本和部分失败不能替换有效版本。
- [ ] 发布包含源码/界面/node_modules/运行时/许可证及逐文件 hash；排除真实设置、Key、备份、缓存和测试数据。
- [ ] 仅接受用户指定的已解压本地发布目录，验证后旁装 versions/<version>，下一次启动切换；回退不强制降级数据。
- [ ] 官方固定版本运行时在独立下载目录核验 SHASUMS256 后复制，保留来源和 LICENSE；不将 checksum 当发布者签名。
- [ ] 在不依赖系统 Node/npm 的环境里从发布目录 smoke 启动；全套测试。

## Task 8: 验收与维护资料

**Files:** README.md、CHANGELOG.md、docs/验收记录.md；必要的狭窄修复。

- [ ] 按设计 §12 记录通过、失败与未验证；模拟双目录不代替真实第二台机器。
- [ ] 运行全部测试、语法检查、发布敏感信息扫描和含中文/空格路径启动。
- [ ] 做必要的独立代码/安全审查；认证失败如实记录，不改模型或凭证绕过。
- [ ] 提供程序/发布包/启动入口和中文维护步骤；未实现项目不能标成已完成，不提交或推送 Git。

## Self-review

- 推荐/汉化对应 3/5；扫描/版本对应 2；迁移/脱敏/备份对应 1/4；本机授权/UI 对应 6；升级/发布对应 7；完整验收对应 8。
- 所有任务使用相同 items/id/host/hash/operations 身份字段；调用标识不因汉化改变。
- 五类 Review Focus 均指定测试；不在计划中授权真实配置写入或付费 API。
