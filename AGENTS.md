# AGENTS.md

> X CLI（`@dyyz1993/xcli-core`）的工作手册。在这个仓库工作的 Agent **先读完本文**。

## 0. 这个仓库是什么

一个**通用的、与领域无关的插件化 CLI 框架**：插件加载、命令注册、scope、session、daemon、
WebSocket、输出格式化、脚手架、RC 配置。任何基于它构建的 CLI（xbrowser、mpage/xpage 等）都依赖它。

- 2026-12-05 从 `dyyz1993/mpage` 的 `packages/core` 用 `git subtree split` 剥离成独立仓库，历史保留（75 个提交）。
- **npm 包名不变**：仍是 `@dyyz1993/xcli-core`，只搬仓库位置。
- 当前版本 0.19.x。剥离后有一个 breaking 改动要做（见 §2），届时发 0.20.0。

## 1. 铁律（owner 定调，原话）

1. **底层库不得把自己的目录名强加给上层产品。**
   > 「你本来就是底层库，是自由度很高的，所以你不应该约束 X CLI……应该默认按照产品的 project name 为主，而不是要强制或者是提供 X CLI 这个目录。」

   → 框架**不提供任何基于产品名的默认路径**。插件目录、session 目录、storage、config 目录一律由**调用方显式传入**。未传时不扫描任何目录，而不是猜一个。代码里不允许再出现 `.xcli` 字面量作为默认值。

2. **插件所有的下载/安装方式都由这一层实现。**
   > 「插件所有的下载方式应该都是由这个去实现才对。」

   → 上层产品不应各写一份安装器。安装器（local / npm / git / url / 静态索引）在本仓库实现，是唯一实现；上层只传目标目录。

3. **面向所有需要插件的产品，不只是 xbrowser。** 任何新 API 先问「xbrowser 之外的 CLI 用它别扭吗」。

## 2. 待做（按顺序，每个独立 PR）

### ① 删 `.xcli` 默认值（breaking → 0.20.0）

已知的硬编码（搬过来时的位置，改前重新 grep）：

| 位置 | 内容 |
|---|---|
| `src/constants.ts:25-30` | 已标 `@deprecated`，仍导出 `CONFIG_DIR = ~/.xcli` |
| `src/debug/debug-host.ts:67-72` | `defaultPluginDirs()` 扫 `<cwd>/.xcli/plugins`、`../.xcli/plugins`、`~/.xcli/plugins` |
| `src/session/session-persistence.ts:40` | 默认 `~/.xcli/sessions` |
| `src/output/tips-engine.ts:9` | 提示文案写死 `~/.xcli/storage/<plugin-id>.json` |
| `src/scaffold/templates/minimal-plugin.ts:49` | 模板注释写死 `~/.xcli/…` |
| `__tests__/unit/constants-branches.test.ts` | 断言默认值是 `.xcli`——随实现一起改 |

做法：构造函数/工厂的目录参数改成**必填或显式可选**（未给 → 该能力不可用并报清楚的错），提示文案用调用方传入的名字或去掉路径。`constants.ts` 里那组 deprecated 常量直接删。

### ② 安装器重做

现状（`GitInstaller.install`）：`execSync(\`git clone ${repoUrl} ${targetDir}\`)`——字符串拼接（注入面）、无 `--depth 1`、只认仓库根目录、不钉 commit。xbrowser 那边另有一套稍好的（`execFile` + `--depth 1`，但同样不认子目录），两份都残缺。

要做：
- 全部用 `execFile` 参数数组，不过 shell
- git：`--depth 1`、**子目录**（sparse-checkout 或 clone 后进子目录）、**钉 commit**（记录 `rev-parse HEAD`，可指定 tag/ref）
- 来源：local / npm / git / url / **静态索引**（一个 `index.json`，条目形如 `{name, version, repo, path, ref, permissions}`；安装器读索引后按 `repo + path + ref` 走 git 子目录安装。索引 URL 可配置，默认无）
- 目标目录由调用方传
- 校验 + 权限闸门挂在安装器里。xbrowser 的访问面报告（`dyyz1993/xbrowser` 的 `src/plugin/access-report.ts`，判定用例在 `tests/plugin/access-report.test.ts`）可以上提为通用能力——先读它，别重新发明
- 可吸收 xbrowser `src/plugin/install-sources/*.ts` 里已验证的部分（tarball 解包、入口文件校验）

### ③ CI

mpage 的 workflow 没跟过来。需要：PR 上跑 `pnpm run build && pnpm run typecheck && pnpm run lint && pnpm run test`；发版走 tag 触发 + `NPM_TOKEN`。

### ④ 发版协调（唯一硬冲突）

`@dyyz1993/xcli-core` 现在由 **mpage 的 CI** 用 mpage 的 `secrets.NPM_TOKEN` 发（`mpage/.github/workflows/publish.yml`，按 `packages/core/package.json` 路径触发）。本仓库接手前：
1. owner 在本仓库 Settings → Secrets 配 `NPM_TOKEN`
2. **mpage 停发 core**：`publish.yml` 的触发路径和 job 去掉 core，`packages/xcli-browser` / `create-xcli` 的 `workspace:*` 改成 npm 版本
3. 顺序：先停 → 再从本仓库发 0.20.0。两边同时发会抢包名

**做到需要 owner 配 secret 这一步时停下来问，不要绕。**

## 3. 日常工作方式

```bash
pnpm install            # 本仓库用 pnpm（lockfile 已入库；npm install 会撞 arborist 的 bug）
pnpm run build          # tsup → dist/
pnpm run typecheck
pnpm run lint           # eslint + prettier（.eslintrc.cjs / .prettierrc 在仓库根）
pnpm run test           # vitest，68 文件 / 1274 用例
```

- 四项全绿再提 PR；commit 首行 ≤ 80 字符，类型前缀（feat/fix/docs/chore/refactor/test）。
- **不在本机起浏览器。** 本仓库的测试都不起浏览器，保持这样——需要真浏览器的测试不属于框架。
- 本机是远程桌面 + CI 机：`uptime` 1 分钟负载 > 18 时不要跑全量测试。
- 进程清理只用 PID，不按名字 kill。
- **测试不依赖任何产品的插件目录**：用 `__tests__/fixtures/` 里的夹具插件（已有 `simple-plugin` `js-plugin` `debug-host-plugin` 等）。`debug-host.test.ts` 曾经去 mpage 的 `.xcli/plugins` 加载 `baidu`，那是反面教材。

## 4. 不要做的事

- 不改 `dyyz1993/xbrowser`、`dyyz1993/xbrowser-plugins`（那是 xbrowser 侧会话的）；不改 `mpage`（除非是 §2④ 的停发 PR，且先告诉 owner）
- 不新增任何基于产品名的默认路径
- 不在本仓库放站点插件——那是产品/插件仓库的事；这里只有框架 + 脚手架模板
- 包名不改（`@dyyz1993/xcli-core`）

## 5. 相关仓库

| 仓库 | 关系 |
|---|---|
| `dyyz1993/mpage` | 本仓库的来源；剥离后它依赖 npm 上的 core |
| `dyyz1993/xbrowser` | 最大的下游；它自己的安装器（`src/plugin/install-sources/`）和 `.xcli` 路径会在 core 新版发布后删除 |
| `dyyz1993/xcli-framework` `dyyz1993/xcli-v2` | 2026-05-03 的废弃实验（core 0.3.0），不要用、不要覆盖 |
