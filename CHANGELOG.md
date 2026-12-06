# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.23.0] - 2026-12-06

### 新增

- 安装器可以安装插件在 `package.json` 的 `dependencies` 里声明的东西了，**默认关闭**（不传开关时和以前
  完全一样）：`PluginInstallerOptions.installDependencies: true`，或单次调用的
  `InstallOptions.installDependencies`（`install` / `installAll` / `update`，后者在传了的时候转交）。开着时，
  在访问闸门**之后**、插件落盘**之前**，用 npm 把声明的包装进插件自己的 `node_modules`：
  - 只装 `dependencies`；`devDependencies`、`peerDependencies`、`optionalDependencies` 永远不装。
  - 宿主提供的包（框架和它运行时依赖的那些，`zod` 在内）不装第二份，插件 import 到的是正在运行的那份。
  - npm 的生命周期脚本全部禁用（`--ignore-scripts`），任何一层都没有脚本会跑；传递依赖按 npm 的解析来。
  - 装成链接的依赖（`file:` 目录、`link:`）被拒绝；插件目录里已经有 `node_modules` 的不动，也不调 npm。
  - 失败抛 `PluginDependenciesFailedError`（`PLUGIN_DEPENDENCIES_FAILED`，`cause` 是 npm 的 `ProcessError`），
  插件不落地；npm 的 stderr 说得出原因时（E404、E401/E403、网络、超时）错误用话说出来。
  - 装了什么记在 `InstalledPlugin.installedDependencies`（`[{ name, spec, version }]`，`version` 是 npm 装上的
    确切版本）和清单里；什么都没装时没有这个字段。
  - 进度多一个阶段 `dependencies`（在 `gate` 和 `place` 之间）；npm 跑之前输出一行说明：这些包的代码会随插件
    运行，访问面报告没有读过它们。
  - `PluginInstallerOptions.registry`：npm 从哪个 registry 装插件的依赖；插件来自带 `registry` 的 `npm` 来源
    时用那个。校验和 `npm` 来源的 registry 相同。
  - 插件自己带 `package-lock.json` 或 `npm-shrinkwrap.json` 时，按 npm 自己的规矩沿用：锁定的版本只要还满足
    `dependencies` 里声明的范围就装它（实测 npm 10：范围 `^1.2.0` 配钉在 1.2.5 的锁，装到 1.2.5），不再满足的
    重新解析（范围改成 `^1.2.6`，装到 1.2.8）。锁文件被原样拿去给 npm 参考（绝不改动）；没有时，声明的范围按
    安装那天的 registry 解析。npm 自己的锁文件（`node_modules/.package-lock.json`
    和 scratch 目录里的 `package-lock.json`）**不留在插件里**——它们描述的是一个装完就消失的 scratch
    manifest；装了什么以 `installedDependencies` 为准。
  - npm 的 `--prefix` 用 scratch 目录的**真实路径**（`realpathSync`）：路径里有符号链接时（macOS 的
    `/tmp/…`、软链的插件目录），npm 写的锁文件键会向上爬出目录树（实测 npm 10：键形如
    `../../../private/tmp/…` 而不是 `node_modules/<package>`）；真实路径下是好的。
  - **为什么默认关闭**：这些包的代码会随插件运行，而访问面报告读的是插件自己的文件、不是这些包——报告说
    `low`，对它们什么也没说。
  用例：`__tests__/plugin/installer/dependency-install.test.ts`（真 npm，不出网，依赖是当场 `npm pack` 出来的
  tarball）；公网用例和产物冒烟各加了一组。
- 安装器不下载插件自己声明的依赖，这一点以前只写在文档里：一个 `package.json` 里写着
  `"dependencies": { "left-pad": "^1.3.0" }`、入口文件又 import 了它的插件，装得上、不警告、清单里也
  没有痕迹，直到 `loadPlugin` 报 `Cannot find package 'left-pad' imported from …`。现在同样的信息出现在
  四个地方，**没有任何行为变化**（仍然什么都不下载）：
  - 访问面报告多一个字段 `dependencies`（插件在 `package.json` 的 `dependencies` 里声明的包，按名字
    排序）；`formatAccessReport` 多一行 `Dependencies: <name> <spec>, …`，说明这些只是声明的、报告
    读的是插件自己的文件而不是这些包；没有时是 `Dependencies: none`。
  - `install` 在访问闸门**之后**（被拒绝的插件不多花任何代价）看暂存目录：声明的包既不是宿主提供的
    （框架和它运行时依赖的那些），插件自己的 `node_modules` 里也没有时，输出一行警告，并放进
    `InstalledPlugin.warnings` 和清单，和 listing 的弃用说明同一个做法。
  - `inspect` 对「来源就是一个插件」的情况多返回 `uninstalledDependencies`（没有时是 `[]`）；来源里
    有多个插件时没有这个字段。
  - `loadPlugin` 因为 `Cannot find package '…'` / `Cannot find module '…'` 失败、而那个包正是插件在
    `dependencies` 里声明的时，**在同一个错误对象的 `message` 末尾**追加一句提示（`code` 和堆栈的帧
    都留着）；别的原因失败、或者缺的包不是它声明的，消息原样不动。`scanAndLoad` 的 `failed` 里
    带这句提示。
- 只读 `dependencies`；`devDependencies`、`peerDependencies`、`optionalDependencies` 不算。导出
  `PluginDependency`、`readPluginDependencies`、`dependenciesOf`、`providedPackageNames`、
  `uninstalledDependencies`、`uninstalledDependenciesWarning`、`missingPackageName`、
  `missingDependencyHint`（`src/plugin/dependencies.ts`）。

## [0.22.0] - 2026-12-06

### 修复

- 插件的默认导出是 `async` 函数时，`loadPlugin` 原来不等它：第一个 `await` 之后注册的命令，在
  `loadPlugin` / `scanAndLoad` 返回时还不存在；它在 `await` 之后抛出的错误也不算加载失败，而是变成
  `unhandledRejection`（默认会让 Node 进程退出），扫描时还把它算进 `loaded`。现在加载会等这个函数：
  它注册的东西在加载返回时都在，它 reject 就是加载失败（`loadPlugin` 抛出，实例状态是 `error`，
  `scanAndLoad` 把它列在 `failed` 里）。
- **行为变化**：加载会一直等到默认导出的 promise 落定。一个永远不落定的默认导出，会让它的插件
  加载不完；以前是不等它、直接往下走。长时间运行的后台工作不要放在默认导出里，放到命令的
  handler 或 `onLoad` 里去起。
- `loadPlugin` 不认插件目录，而文档里的四处示例传的都是目录（`plugin.path` 是
  `join(pluginsDir, name)`，`loadPlugin('./plugins/my-plugin')` 也一样）：它把路径原样交给
  `import()`，目录只会得到 `ERR_UNSUPPORTED_DIR_IMPORT`。现在它像扫描那样解析入口：目录里有 `index.ts`
  就用它，没有就用 `index.js`；两个都没有时抛出的错误点名这个目录。传入口文件的用法不变，插件 id 仍
  是目录名。
- 默认导出不是函数的模块（导出一个对象、没有默认导出）原来算加载成功：状态是 `loaded`，什么都没注册，
  产品分不清它和一个能用的插件。现在它算加载失败：`loadPlugin` 抛出的错误点名插件并说明默认导出
  必须是接收插件 API 的函数，实例状态是 `error`，`scanAndLoad` 把它列在 `failed` 里。
- 安装器开着 `requireMetadata: true` 时，没有 `package.json` 的插件照样装得上：检查写的是「有
  `package.json` 且没有这个键」。现在这样的插件也被拒绝（`PLUGIN_INVALID`），错误说明它没有
  `package.json`。严格模式只看键在不在，空的元数据对象（`"xcli": {}`）仍然通过，这一点没有变。
- 安装器开着 `requireMetadata: true` 而产品没有传 `metadataField` 时，每个插件都被拒绝，连
  `package.json` 里带着完整的 `"xcli": { "name": "…" }` 的也一样：读 `package.json` 的那两处调用把
  `undefined` 当字段名传了下去，于是什么元数据都没读到。现在它们按生效的字段名读（产品给的，没有就是默认的
  `xcli`），和校验与访问面报告用的是同一个。
- **行为变化**：`findPluginCandidates` 把根目录下面的一个目录算作插件，要它同时有入口文件**和自己的
  `package.json`**（能解析成对象）。根目录本身和用 `subdir` 点名的目录仍然只要入口文件。以前只要入口
  文件，于是一个不是插件的 npm 包里的 `lib/`、`src/` 也被当成插件。插件是没有 `package.json` 的裸目录的
  仓库，`inspect` / `installAll` 从此发现不了它们。装了一个不是插件的真实 npm 包、一个装着多个包的真实
  仓库时发现的。`package.json` 是数组时 `readPluginPackage` 返回 `undefined`。
- 已知 git 托管上的 `https://` 地址，以 `.tgz`、`.tar.gz` 或 `.tar` 结尾的（仓库的归档、release 里的
  附件，例如 `https://github.com/<owner>/<repo>/archive/refs/tags/<tag>.tar.gz`，以及
  `https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>`）原来被当成仓库去 clone。现在它们是 `url`
  来源。这种主机上的 `.zip` 会被拒绝，错误说明原因；单个文件前面仍然要写 `url:`。
  `ARCHIVE_EXTENSIONS` 和 `FILE_EXTENSIONS` 从 `src/plugin/installer/source.ts` 导出。

### 测试与 CI

- 安装器对着公网跑的用例：`__tests__/live/plugin-installer.live.test.ts`，17 条，访问公有 GitHub、
  `registry.npmjs.org` 和 jsDelivr。配置是 `vitest.live.config.ts`，命令是 `pnpm run test:live`；默认的
  vitest 配置排除 `__tests__/live/**`，所以 `pnpm run test` 不出网。CI 里每个 PR 多一个任务
  "Installer sources against the public network"，不要密钥，拿不到网就失败、不跳过。

## [0.21.0] - 2026-12-05

### 新增

- 脚手架包 `create-xcli`（`npm create xcli`）搬进本仓库：`packages/create-xcli`。仓库从此是 pnpm
  workspace，根上仍是 `@dyyz1993/xcli-core`。它自己的改动见 `packages/create-xcli/CHANGELOG.md`。
- 导出 `CORE_VERSION`：本包的版本，写在 `src/version.ts`（打包产物读不到 `package.json`）。它和
  `package.json` 不一致时 `__tests__/unit/version.test.ts` 失败，产物冒烟还会从构建里读回来核对。
- 脚手架引擎给每个模板多填一个变量 `coreRange`：`^<major>.<minor>.0`，由 `CORE_VERSION` 得来。模板
  生成的项目写的是 `{{coreRange}}`，不再各写一个范围——此前三个模板写 `^0.9.0`、一个写 `^0.14.0`，
  生成出来的项目依赖的是几个月前的框架，而且没有任何检查发现。

### 修复

- `browser` 模板生成的 `src/commands/index.ts` 一直被截断到第 16 行，编译不过：模板文本里有个没转义
  的反引号，把外层模板字符串提前结束了，TypeScript 却照单全收。
- `{{project-name}}` 从来没被替换过：`{{ }}` 里的名字不允许带连字符。
- `killAllDaemon()` 在还没有配置目录的机器上（全新的 CI runner、新用户）抛 `ENOENT`：它直接
  `readdirSync(configDir)`，现在目录不存在就当没有可清理的文件。同族的 `stopDaemon` /
  `isDaemonRunning` / `getDaemonStatus` 本来就处理了缺失的文件。

### 测试与 CI

- `ScaffoldEngine` 和五个模板此前在本仓库没有测试：新增 `__tests__/unit/scaffold.test.ts`，生成的
  每个脚本逐个解析。
- 新增脚手架冒烟 `scripts/artifact-smoke/scaffold.mjs`（`pnpm run test:scaffold`）：用构建出的
  `create-xcli` 把每个模板生成一遍；第二次必须拒绝且什么都不写；`npm install` 时框架用本仓库
  `npm pack` 出来的包，不从 registry 取；再 `npm run build`（插件模板改为类型检查）和
  `node <bin> --help`。CI 里每个模板一个任务，五个全过。
- 产物冒烟多一项：构建携带的版本等于 `package.json` 的版本。
- `build` / `typecheck` / `lint` / `test` 都覆盖 `packages/create-xcli`；护栏测试的扫描清单加了
  `packages` 和 `pnpm-workspace.yaml`。
- `.github/workflows/*.yml` 在单元测试里解析（`__tests__/unit/workflows.test.ts`）：`publish.yml` 曾带着
  一个以 `@` 开头、没加引号的任务名合进 `master`，而它不在 PR 的 CI 里跑。

### 发布

- `publish.yml` 认两种 tag：`v<版本号>` 发本包，`create-xcli-v<版本号>` 发 `create-xcli`；先发本包。
  手动运行时 `dry_run` 默认为开。

## [0.20.0] - 2026-12-05

### Added

- 插件安装器 `PluginInstaller`：安装方式的唯一实现，目录由调用方传入（`pluginsDir` 必填）。同一个
  流程走完所有来源——取到暂存目录 → 校验入口 → 访问闸门 → 原子就位（失败不留痕）→ 写清单
  `.installed-plugins.json`（来源 + 确切版本）。内置五种来源：
  - `git`：远端仓库或其中某个子目录，按分支 / tag / commit 浅取，记录 commit；全部走 `execFile`
    参数数组，不过 shell，`GIT_TERMINAL_PROMPT=0` 不弹凭据提示
  - `npm`：由 `npm pack` 解析与下载（作用域、版本范围、dist-tag、私有 registry、`.npmrc` 鉴权都
    交给 npm），下载后校验 integrity 再解包
  - `url`：`https` 的 tarball 或单文件插件，可选 integrity 校验、大小上限、超时
  - `local`：本机目录（复制，不带 `.git`；本地是用户自己的代码，只告知不询问）
  - `index`：静态插件索引（URL / 文件路径 / 对象），条目指向 git 仓库里的一个目录；框架不内置
    任何默认索引地址
  - `install(source)` 接受结构化的 `PluginSource` 或简写字符串（`github:owner/repo/sub@ref`、
    `@scope/pkg@^1`、`./dir`、`index:<url>#<name>` 等，见 `docs/plugin-installer.md`）
  - 一个仓库 / 目录里有多个插件：`inspect()` 列出候选，`subdir` 指定其一，`installAll()` 全装
    （只取一次，逐个过闸门）；恰好只有一个时自动选它
  - 自定义来源：`sources.register(kind, acquirer)`，来源种类只负责把文件取到暂存目录，校验 / 闸门 /
    就位 / 清单对所有种类一致；用内置种类的名字注册即替换内置实现
  - `update` / `uninstall` / `list` / `get` / `isInstalled` / `inspect` / `readIndex` / `loadIndex`；错误类带 `code`
    （`PLUGIN_SOURCE_INVALID`、`PLUGIN_NOT_FOUND`、`PLUGIN_INVALID`、`PLUGIN_INTEGRITY_MISMATCH`、
    `PLUGIN_ACQUIRE_FAILED`、`PLUGIN_ALREADY_INSTALLED`、`PLUGIN_NOT_INSTALLED`）
- 插件访问面报告与安装闸门 — `analyzePlugin` / `formatAccessReport` / `gateOnPluginAccess`：
  安装前静态扫描插件源码会用到的 Node 能力（shell、动态代码、环境变量、文件、网络、进程等），
  风险高的插件在安装前须经确认；`metadataField`、`infrastructureHosts`、`declaredPermissions`、
  `productName` 均由调用方传入
- 装好的插件能 import 到框架和 `zod`（之前在产品自己的插件目录里两者都找不到，只有插件目录恰好在
  某个 `node_modules` 之下时才能加载）：
  - 加载器把**正在运行的那份**框架交给插件：插件里 `import { fail, ok } from '@dyyz1993/xcli-core'`
    拿到的就是当前进程的框架，不是第二份拷贝，与插件在哪个目录无关
  - 安装器安装后在 `<pluginsDir>/node_modules/<package>` 放链接，指向框架和框架运行时所用的包
    （`zod`、`ws`、`jiti`），不下载任何东西；加载器从插件目录加载时只把这些链接重新指到当前
    运行的那份（产品升级后框架换了位置），绝不新建，同名的真实目录也从不替换
  - `linkPluginRuntime(dirs, options?)` 导出，需要时可自行调用；链接失败不阻塞安装，
    记在 `plugin.warnings` 里
- 静态索引只有一种格式，每一份索引都按它整份校验：
  - 顶层是对象：`version` 必须是 `1`，`updated` 是 ISO 8601 时间，`plugins` 是数组。也接受裸数组，
    它就是没有 `version` / `updated` 的同一种格式。对象不带 `version`，或 `version` 不是 1，整份拒绝
    ——索引不能自己决定自己被读得多严
  - 条目必填 `name / version / repo / path / ref`：`name` 是小写字母、数字和 `-`（最长 64）；`repo`
    只能写成 `https://`、`ssh://` 或 `git@host:path`（不写 `file://`、本地路径、`owner/repo` 简写）；
    `path` 是仓库内的相对路径（仓库根写 `"."`，不含 `..`、`\`、控制字符）；`ref` 不以 `-` 开头
    （最长 200）；`commit` 是 40 位提交号；`permissions` 是访问面报告词表里的词、不重复；`reviewed`
    是布尔值；`homepage` / `site` 是 http(s) 地址
  - `name` 与 `repo + path` 各自唯一（同一个仓库的不同写法算同一个）；弃用条目的 `replacedBy`
    必须在册。违反任一条**拒绝整份索引**并指出第几条、哪个字段
  - 取回文件后核对清单说的话：`package.json.version` 必须等于条目的 `version`，HEAD 必须等于
    条目的 `commit`，`path` 必须是直接含 `package.json` 的目录，否则报错、不落盘；条目没给
    `commit` 时清单记录实际取到的提交
  - 条目里框架不读的字段原样保留在 `entry.extra`；`deprecated` 条目照常安装，先在输出里说明
  - 清单记录索引的来源（`resolved.index`）
- `readPluginIndex(input)` / `loadPluginIndexDocument(from)` / `installer.readIndex(from)`：整份读，
  拿得到 `version`、`updated` 和插件；`normalizePluginIndex` / `loadPluginIndex` /
  `installer.loadIndex` 只给插件
- `install(source, { name })`：给插件起一个与包名无关的名字（CLI 的 `--name`）
- `install(source, { reviewed: true })`：调用方自己说「这一个评审过」——没有索引替它说的来源
  （产品自带的 marketplace）也能让中风险插件只披露、不询问；高风险照旧不豁免。传了就压过清单里的
  `reviewed`，不传则由清单决定。`installAll` 里对每一个插件都算，`update` 里不自动沿用
- `PluginInstaller({ requireMetadata: true })`：`package.json` 没有元数据字段的插件拒绝安装，
  而不是只警告
- `exports` 增加 `require` 和 `default` 条件：CommonJS 插件可以 `require('@dyyz1993/xcli-core')`
  （Node 20.19+ / 22.12+ 支持 require ESM；更早的版本报 `ERR_REQUIRE_ESM`，而不是以前误导性的
  「找不到模块」）
- `createDebugHost()` 增加 `pluginPackageName` 选项

### Removed

- **破坏性** 旧的安装器家族整体删除，由 `PluginInstaller` 取代（见上「Added」）：
  `PluginInstallerRegistry`、`PluginInstaller`、`PluginInstallerType`、`InstallOptions`、
  `PluginInstance`（导出名 `InstalledPluginInstance`）、`LocalInstaller`、`NpmInstaller`、
  `GitInstaller`、`UrlInstaller`、`BuiltinInstaller`、`detectSourceType`、`deriveName`、
  `SourceType`，以及 `downloadToFile`（无大小上限、不可注入 fetch 的旧版）。
  旧实现的问题：git 克隆是 `execSync` 拼字符串、不认子目录、不钉 commit；npm / url / git 各装到
  不同的子目录（`node_modules/`、`url-plugins/`、插件根目录），没有统一的清单，也没有闸门。
  迁移对照：

  | 以前 | 现在 |
  |---|---|
  | `new PluginInstallerRegistry({ pluginsDir })` | `new PluginInstaller({ pluginsDir, productName })` |
  | `registry.install('git', url)` | `installer.install(url)` 或 `installer.install({ type: 'git', url })` |
  | `registry.install('npm', name, { registry })` | `installer.install({ type: 'npm', spec: name, registry })` |
  | `registry.install('local', dir)`（只登记、不复制） | `installer.install({ type: 'local', dir })`（复制进插件目录） |
  | `registry.install('url', url)`（单文件） | `installer.install({ type: 'url', url })`（tarball 或单文件） |
  | `registry.install('builtin', name)` | 内置插件不走安装器：把目录交给加载器（`pluginDirs` / `loadPlugin(path)`） |
  | `registry.listAll()` / `installer.list()` | `installer.list()`（读清单） |
  | `registry.update(id)` / `registry.uninstall(id)` | `installer.update(name)` / `installer.uninstall(name)`，`name` 是插件目录名 |
  | `detectSourceType(source)` / `deriveName(source, type)` | `parsePluginSource(source)` / `describePluginSource(source)` |

  npm 插件不再装进 `<pluginsDir>/node_modules/<name>`，而是和其它来源一样装进
  `<pluginsDir>/<name>`（去掉 scope）。仍然导出：`extractTarGz`、`flattenPackageRoot`、
  `verifyPlugin`、`safeCleanup`。
- 已废弃的常量 `CONFIG_DIR`、`SESSION_DIR`、`DAEMON_CONFIG_PATH`、`DAEMON_SOCKET_PATH`、
  `DEFAULT_CHROMIUM_PATH`、`DAEMON_PORT`（`src/constants.ts`）。它们把 `~/.xcli` 写死在框架里；
  请改用 `createPaths(core.config)`、`getChromiumPath(core)`、`getDaemonPort(core)`
- `rc-config.ts` 的 `CONFIG_FILE` 常量。请改用 `path.join(core.configDir, 'config.json')`
- `ArchiveStoreConfig.configDirName`：归档目录只由 `archiveDir` 决定
- 内部函数 `ensurePluginDependencies`（未导出、无人调用）：它在插件目录里跑 `npm install`，
  装一份 registry 上的框架拷贝（钉在 `^0.13.0`）和 `zod` 给插件用。上面的链接取代了它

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
  - 加载器只把 `pluginPackageName` 指定的包名映射到框架，不再回退到 CLI 自己的 `name`
    （这个回退指向的文件从来不存在，从没生效过；留着还可能盖住同名的真实包）
  - `generateSiteHelp()` 不再默认 `cliName: 'xcli'`；未传时提示为 `Use '<site> <command> --help'`
  - 排错提示（`generateTips`）不再出现 `~/.xcli/storage/...` 和 `xcli <site> login`
  - **行为变更** 命令返回失败结果（`fail()`）时，`core.run()` 的返回值 / 进程退出码从 0 变为 1。
    依赖「失败也退出 0」的脚本需要留意

### Fixed

- 插件在运行时 import 框架包名时加载失败：加载器给 jiti 的别名指向 `<包根>/index.ts`，这个文件
  从来不存在（源码在 `src/index.ts`，产物在 `dist/index.js`）
- 插件路径里有空格、`#` 或 `%` 时加载失败（原来直接拼 `file://` + 路径，现在走 `pathToFileURL`）
- handler 返回 `fail(...)`（`success: false` 的 `CommandResult`）时，原来当成成功结果处理：照常打印
  data、退出码 0、`message` 不输出（文本模式下甚至带着 ✅）。现在退出码 1，`message` 打到 stderr，
  与 handler 抛错时一致；`--json` / `--yaml` 模式下 data 仍在 stdout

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
