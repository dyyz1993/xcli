# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- 插件访问面报告与安装闸门 — `analyzePlugin` / `formatAccessReport` / `gateOnPluginAccess`：
  安装前静态扫描插件源码会用到的 Node 能力（shell、动态代码、环境变量、文件、网络、进程等），
  风险高的插件在安装前须经确认；`metadataField`、`infrastructureHosts`、`declaredPermissions`、
  `productName` 均由调用方传入

### Removed

- 已废弃的常量 `CONFIG_DIR`、`SESSION_DIR`、`DAEMON_CONFIG_PATH`、`DAEMON_SOCKET_PATH`、
  `DEFAULT_CHROMIUM_PATH`、`DAEMON_PORT`（`src/constants.ts`）。它们把 `~/.xcli` 写死在框架里；
  请改用 `createPaths(core.config)`、`getChromiumPath(core)`、`getDaemonPort(core)`
- `rc-config.ts` 的 `CONFIG_FILE` 常量。请改用 `path.join(core.configDir, 'config.json')`
- `ArchiveStoreConfig.configDirName`：归档目录只由 `archiveDir` 决定

### Changed

- **破坏性** 框架不再提供任何基于产品名的默认目录（`.xcli`）。所有目录由调用方显式传入，
  未传入时能力不可用并报清楚的错误，而不是猜一个路径：
  - `new FileSessionPersistence(baseDir)`：`baseDir` 变为必填（原默认 `~/.xcli/sessions`）
  - 归档函数（`saveArchive` / `loadArchive` / `listArchives` / `searchArchives` /
    `appendCommandToArchive`，以及经由 `validateExecution` 的回归校验）必须先调用
    `configureArchiveStore({ archiveDir })`，否则抛出
    `Archive store is not configured: call configureArchiveStore({ archiveDir }) before using archives`
    （原默认 `~/.xcli/archives`）
  - `createDebugHost()` 不再扫描 `./.xcli/plugins`、`../.xcli/plugins`、`~/.xcli/plugins`；
    按名字 `load()` 需要传 `{ pluginDirs: [...] }`，否则报
    `No plugin directories configured`。按绝对路径加载不受影响
  - `requireLogin()` 的登录提示不再默认写 `xcli <site> login`：站点由 `createSite()` 创建时
    使用 `core.config.name`，直接 `new SiteInstanceImpl()` 且未传第三个参数时提示为
    `<site> login --username ...`
  - `generateSiteHelp()` 不再默认 `cliName: 'xcli'`；未传时提示为 `Use '<site> <command> --help'`
  - 排错提示（`generateTips`）不再出现 `~/.xcli/storage/...` 和 `xcli <site> login`

## [0.19.2] - 2026-12-05

> 第一个从这个仓库发布的版本。代码与 0.19.1 相同，变化都在仓库、构建和发布上。

### Changed

- `package.json` 的 `repository`、`homepage`、`bugs` 指向本仓库
- 包管理器固定为 pnpm 10.24.0（`packageManager`）
- 持续集成：Node 20 / 22 / 24 上构建、类型检查、lint、测试
- 发布改为 npm Trusted Publishing（OIDC），不再使用 token
- 文档、注释和测试示例里不再出现任何下游产品的名字，并有一个测试守着这一点

## [0.19.1] - 2026-09-08

> 这一版当时从本机直接发到了 npm，对应的提交没有推送到 git。独立仓库建好后补录在此，源码同步进本仓库。

### Fixed

- `SiteInstance.command()` 的 handler 返回类型放宽为框架自己的 ok()/fail() 契约：
  `CommandResult<z.infer<R>> | CommandResult<unknown> | z.infer<R> | Record<string, unknown>`。
  之前严格限定为 `Promise<z.infer<R>>`，所有声明了 `result` schema 的插件都过不了类型检查（mpage #55）
- `CommandContext` 声明宿主注入的成员：`cdpEndpoint`、`sessionId`、`waitForHuman`、`detectAntiBot`

### Added

- 命令配置新增 `loginRequired?: 'none' | 'optional' | 'required'` 类型声明

## [0.19.0] - 2026-06-24

### Added

- `OutputFormatter.formatEnvelope(result, options?)` — 将 `CommandResult` 包装为标准 JSON 信封
  - 统一格式：`{ success, command, data, error, meta: { duration } }`
  - 所有基于 xcli-core 的 CLI 工具通过此方法获得一致的 JSON 输出
  - 支持 `extraMeta` 参数扩展 meta 字段
  - 默认 `mode: 'json'`，也支持 yaml/text 输出
- 导出 `EnvelopeFormatOptions` 类型

### Changed

- 向后兼容，不影响现有 `format()` / `formatError()` / `formatSuccess()` 方法

## [0.18.0] - 2026-06-24

### Added

- `parseArgs()` 新增 `booleanFlags` 选项：指定哪些 flag 是布尔类型，不消耗后面的参数
  - `parseArgs(['--json', 'goto url'], { booleanFlags: ['json', 'yaml'] })` 现在正确将 `--json` 解析为 `{ json: true }`，`'goto url'` 作为位置参数

### Fixed

- `--json` / `--yaml` 等布尔 flag 不再错误吸收后面的参数（Close #46）

## [0.17.0] - 2026-06-24

### Fixed

- **help-generator**: `zodParameters()` / `zodResult()` 现在能正确展开 `ZodDefault`/`ZodOptional`/`ZodNullable` 顶层包装，提取底层 `ZodObject` 的字段信息
  - 之前 `z.object({...}).default({})` 导致 Parameters 节为空
  - 新增 `extractShape()` 递归展开方法
- **help-generator**: 数组类型显示从 `[[string]]` 改为 `[string[]]`（更接近 TypeScript 语法）
- **help-generator**: 枚举值兼容 Zod v4 模式（`_def.entries`），现在正确显示枚举常量如 `[load|domcontentloaded|networkidle]`

### Changed

- 无破坏性变更，所有改动仅在 help 渲染层，不涉及运行时 API

## [0.16.0] - 2026-06-24

### Added

- `tipsToMessages(tips)` — 将 `Tip[]` 转回 `string[]`（提取 message），用于归档、IPC 边界等需要纯字符串的场景
- 导出 `tipsToMessages` 至公共 API（`index.ts`）

### Changed

- `ok()` / `fail()` 向后兼容：参数类型从 `tips?: Tip[]` 改为 `tips?: Array<string | Tip>`
  - 插件层零改动，`ok(data, ['采集到 5 条'])` 仍可正常工作
  - 内部自动通过 `normalizeTips()` 归一化为 `Tip[]`，返回值 `CommandResult.tips` 保持 `Tip[]`
- `CommandArchiveEntry.result.tips` 保持 `string[]`（归档是磁盘格式），新增 JSDoc 提示用 `tipsToMessages()` 转换

### Fixed

- `handlerMiddleware`（core.ts）合并 tips 时的 `string` / `Tip` 混排 bug
  - 之前 `[...result.tips, ...ctxTips]` 会把插件返回的 `string[]` 和 `ctx.tips.collected`（`Tip[]`）混在一个数组里
  - 现在统一 `normalizeTips()` 后再合并
- 即使插件绕过 `ok()` 直接返回 `{ data, tips: ['字符串'] }` 也能正确归一化

## [0.15.0] - 2026-06-16

### Added

- **分层存储** — `ctx.storage` 扩展为四层：plugin/global/cache/tmp
- `GlobalStorage` — 全局共享存储（`~/.{cli}/global.json`）
- `CacheStorage` — 带 TTL 过期的缓存（`~/.{cli}/cache/{pluginId}/`）
- `TmpStorage` — 进程级临时文件（`/tmp/{cli}-{pid}/{pluginId}/`）
- `CompositeStorage` — 包装四层存储，顶层 delegate 到 plugin
- `ctx.config` — 从 rc-config loader 加载用户配置
- `PluginStore` / `GlobalStore` / `CacheStore` / `TmpStore` — 分层存储接口类型

### Changed

- `StorageContext` 接口扩展：新增 `plugin` / `global` / `cache` / `tmp` 属性
- `CoreHost` 接口新增 `configDir` 字段
- 顶层 `ctx.storage.get/set` 仍可用（delegate 到 plugin，向后兼容）

## [0.14.0] - 2026-06-16

### Added

- `TipCollector` — 结构化 Tips 系统，支持 level (info/warn/error) 和 label
- `ctx.tips` — CommandContext 注入 TipCollector，插件执行过程中随时推送 tips
- `SessionManager<TMeta>` — 泛型模板基类，支持子类覆写 allocateSession/restoreSession
- `SessionPersistence<TMeta>` — 持久化适配器接口
- `FileSessionPersistence<TMeta>` — JSON 文件持久化默认实现
- `SessionLifecycle<TMeta>` — 生命周期钩子接口 (onCreate/onClose/onRestore)
- `SessionManager.findOrRestore()` — 内存 → 磁盘 → 恢复的标准流程

### Changed

- `CommandResult.tips` 从 `string[]` 升级为 `Tip[]`（含 level/message/label）
- `SessionManagerContract` 所有方法统一为 async 返回
- Tips 输出按 level 显示不同 icon: info / warn / error
- `generateTips()` 返回 `Tip[]` 而非 `string[]`

### Removed

- 显式 `session open` 命令（改为 `--session` 隐式自动创建，仅影响调用过它的下游）

## [0.7.5] - 2026-05-15

### Added

- `extractPositionalParams(schema)` — extract positional parameter names from Zod schema
- `mapPositionalValues(schema, positional, existing)` — map CLI positional args to schema fields with type coercion
- `unquote(str)` — strip surrounding quotes from CLI argument values
- Smart optional number skip: `z.number().optional()` fields skip non-numeric positional values
- `--flag` priority: named args are never overridden by positional args
- CI template validation job with 24 SUCCESS/FAIL test cases
- Husky pre-commit (typecheck) and pre-push (1551 tests) hooks

### Changed

- CI workflow now includes `template-validation` job
- Feishu notification includes `template-validation` result

## [0.7.0] - 2026-05-12

### Added

- Zod v4 migration and type inference
- Nested sub-commands support (`config get` instead of `config-get`)
- Scaffold engine with 5 templates (base, minimal-plugin, browser, database, api)

### Fixed

- Remove ZodSchema generics from SiteInstance to prevent tsc OOM with Hono
- Simplify GroupedSiteInstance.command() to prevent tsc OOM

## [0.6.0] - 2025-05-05

### Added

- WebSocket server and client for daemon communication
- Real-time session management through WebSocket
- Improved daemon manager with WebSocket support

### Changed

- Enhanced Core.run() argument parsing
- Made CommandScope extensible

### Fixed

- Daemon connection management

## [0.5.1] - Previous

- Initial stable release
