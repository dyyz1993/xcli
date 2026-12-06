# AGENTS.md

> X CLI（`@dyyz1993/xcli-core`）的工作手册。在这个仓库工作的 Agent **先读完本文**。

## 0. 这个仓库是什么

一个**通用的、与领域无关的插件化 CLI 框架**：插件加载、命令注册、scope、session、daemon、
WebSocket、输出格式化、脚手架、RC 配置。任何需要插件的 CLI 都可以用它。

- 2026-12-05 从 `dyyz1993/mpage` 的 `packages/core` 用 `git subtree split` 剥离成独立仓库，历史保留（75 个提交）。
- **npm 包名不变**：仍是 `@dyyz1993/xcli-core`，只搬仓库位置。
- 版本：0.19.x 是剥离时的状态（`0.19.2` 是本仓库发的第一个版本，2026-12-05，代码同 0.19.1）。
  **`0.20.0` 已于同日发布**：目录全部由调用方传入、安装器只有这一份实现——做了什么见
  `CHANGELOG.md` 的 0.20.0 一节。
- **仓库里现在是两个包**（PR #21）：根上仍是 `@dyyz1993/xcli-core`；`packages/create-xcli` 是脚手架
  `npm create xcli`，2026-12-05 从 `dyyz1993/mpage` 搬来，那边从此不再发它。模板本身一直在 core 里
  （`src/scaffold/`），`create-xcli` 只是包在模板外面的一层命令行。
- 版本 `0.21.0`（PR #21，#22，#24）：模板生成的项目依赖 `{{coreRange}}`——见 §2⑥。**已于 2026-12-05 发布**。
- 版本 `0.22.0`（PR #27–#34，2026-12-06 发版；脚手架包同日发到 `0.5.0`）：加载器和安装器的行为有变，
  记在 `CHANGELOG.md` 的 0.22.0 一节（每条一行见 §2① 末尾的那一块）；发版流程见 §2 ④。
- 版本 `0.23.0`（PR #36–#38，2026-12-06 发版；脚手架包同日发到 `0.6.0`）：插件自己声明的依赖——先说出来
  （§2② 末尾第二条），再给开关 `installDependencies` 让安装器去装（§2② 末尾第一条，默认关）。
  记在 `CHANGELOG.md` 的 0.23.0 一节；发版流程见 §2 ④。

## 1. 铁律（owner 定调；带引号的是原话）

1. **底层库不得把自己的目录名强加给上层产品。**
   > 「你本来就是底层库，是自由度很高的，所以你不应该约束 X CLI……应该默认按照产品的 project name 为主，而不是要强制或者是提供 X CLI 这个目录。」

   → 框架**不提供任何基于产品名的默认路径**。插件目录、session 目录、storage、config 目录一律由**调用方显式传入**。未传时不扫描任何目录，而不是猜一个。代码里不允许再出现 `.xcli` 字面量作为默认值。

2. **插件所有的下载/安装方式都由这一层实现。**
   > 「插件所有的下载方式应该都是由这个去实现才对。」

   → 上层产品不应各写一份安装器。安装器（local / npm / git / url / 静态索引 / 自定义来源）在本仓库实现，是唯一实现；上层只传目标目录。

3. **面向所有需要插件的产品，不只是某一个。** 任何新 API 先问「换一个 CLI 来用它，别扭吗」。

4. **仓库里不出现任何下游产品的名字**（owner，2026-12-05）：源码、测试、文档、README、CHANGELOG、
   提交说明、PR 文本都不行，注释和示例值里也不行。护栏是 `__tests__/unit/no-product-references.test.ts`；
   新增顶层文件或目录时把它加进那份扫描清单。

5. **加载方式要全。**
   > 「要支持各种各样的插件加载方式。不管是自定义的、远程注册表的还是仓库的都 OK，包括一个仓库里面有多个插件，或者是一个 NPM 包的都行。」

## 2. 现状（2026-12-06）

### ① 目录全部显式 — 已做（PR #5，breaking）

框架不再提供任何基于产品名的默认目录。`FileSessionPersistence(baseDir)` 的 `baseDir` 必填；归档函数
要先 `configureArchiveStore({ archiveDir })`；`createDebugHost()` 不传 `pluginDirs` 就不扫描任何目录；
`CONFIG_DIR`、`CONFIG_FILE` 那组常量删了，改用 `createPaths(core.config)` 和
`join(core.configDir, 'config.json')`。完整的破坏性清单在 `CHANGELOG.md` 的 0.20.0 一节。

同一批里的行为变更：命令返回 `fail()` 时退出码是 1（原来是 0，消息还不输出）。

**2026-12-06 合进 `master`，随 `0.22.0` 发布**（加载器与安装器的行为，每条一行；细节在 `CHANGELOG.md` 的 0.22.0 一节）：

- #27：插件的默认导出返回 promise 时 `loadPlugin` 等它落定——它注册的东西在加载返回时都在，它 reject
  就是加载失败（扫描时列在 `failed`）。永远不落定的默认导出会让插件加载不完。
- #28：默认导出不是函数的模块算加载失败（原来算加载成功、什么都没注册）。
- #28：`loadPlugin` 接受插件目录（有 `index.ts` 用它，否则 `index.js`；两个都没有就报错并点名目录）。
- #28：严格模式（`requireMetadata: true`）拒绝没有 `package.json` 的插件，并且也按默认字段名 `xcli`
  读元数据（以前产品不传 `metadataField` 时每个插件都被拒）。
- #29（**行为变化**）：根目录下面的目录要同时有入口文件和**自己的** `package.json` 才算插件；根目录
  本身和用 `subdir` 点名的目录只要入口文件。没有 `package.json` 的裸目录仓库，`inspect` / `installAll`
  从此发现不了。
- #31：已知 git 托管上以 `.tgz` / `.tar.gz` / `.tar` 结尾的 `https://` 地址是 `url` 来源（仓库归档、
  release 附件、`codeload.github.com`）；`.zip` 在那里被拒绝；单个文件前面仍要写 `url:`。

### ② 安装器 — 已做（PR #6、#11、#12、#15）

`PluginInstaller`（`src/plugin/installer/`）是安装方式的唯一实现，`pluginsDir` 必填，插件装在哪个
目录由调用方决定。要点：

- 所有来源走同一条流程：取到暂存目录 → 校验入口 → 访问闸门 → 原子就位（失败不留痕）→ 写清单
  `.installed-plugins.json`。外部命令一律 `execFile` 参数数组，不过 shell。
- 来源：`git`（子目录、钉 commit）、`npm`（解析和下载交给 `npm pack`）、`url`（tarball 或单文件）、
  `local`、`index`（静态索引，地址不内置默认值）；自定义来源 `sources.register(kind, acquirer)`。
- `url` 的简写不用写 `url:` 的：`https://example.com/greet.tgz`、`https://example.com/greet.js`；已知 git
  托管上的归档地址也算（#31）：`https://github.com/<owner>/<repo>/archive/refs/tags/<tag>.tar.gz`、
  `https://github.com/<owner>/<repo>/releases/download/<tag>/<file>.tgz`。这种主机上的单个文件要写
  `url:`；`.zip` 被拒绝。
- 一个仓库 / npm 包里有多个插件：`inspect()` 列出候选，`subdir` 指定其一，`installAll()` 全装
  （遇到第一个装不了的就停）。没被点名的目录要有入口文件**和自己的 `package.json`** 才算候选（#29）；
  根目录本身和 `subdir` 点名的目录只要入口文件。
- 严格模式（`requireMetadata: true`）两条规则（#28）：没有 `package.json` 的插件被拒（`PLUGIN_INVALID`）；
  元数据按生效的字段名读——产品传的 `metadataField`，没传就是 `xcli`。只看键在不在，见 §2⑤。
- 静态索引只有一种格式，每一份都按它整份校验（对象带 `version: 1` 和 `updated`；裸数组就是没有这
  两项的同一种格式）：任一条不过，整份拒绝。索引不能自己决定自己被读得多严。
- 访问面报告与安装闸门：`analyzePlugin` / `formatAccessReport` / `gateOnPluginAccess`。
- 装好的插件能 import 到框架和运行时依赖（`zod` 等）：安装器在 `<pluginsDir>/node_modules/` 放链接，
  加载器把**正在运行的那份**框架交给插件，并且只修链接、不新建。

契约与示例：`docs/plugin-installer.md`、`docs/plugin-system.md`。端到端用例（真 http、真 git 服务）：
`__tests__/plugin/installer/e2e.test.ts`。出公网的用例（真 GitHub、真 npm registry、真 https CDN）在
`__tests__/live/`，不在默认的 `pnpm run test` 里，见 §3 的 `pnpm run test:live`。
- 安装器默认**不下载插件自己声明的依赖**（#37，随 `0.23.0` 发布）；传 `installDependencies: true`（安装器的，
  或单次调用的）时，在闸门之后、落盘之前用 npm 把 `dependencies` 装进插件自己的 `node_modules`（脚本全禁用、
  不装宿主已提供的、不装链接、插件自带 `node_modules` 的不动；失败抛 `PluginDependenciesFailedError`，插件
  不落地；装了什么记在 `installedDependencies`）。`registry` 选项指定 npm 从哪装。实现和说明在
  `src/plugin/installer/dependency-install.ts`，用例在 `__tests__/plugin/installer/dependency-install.test.ts`
  （真 npm，不出网）；**默认关闭**是因为这些包的代码会随插件运行，而访问面报告没读过它们。
- 安装器**不下载插件自己声明的依赖**，但说出来（#36，随 `0.23.0` 发布）：访问面报告多一个 `dependencies`
  字段和一行 `Dependencies:`；`install` 在闸门之后对「声明了、既没人提供、插件自己也没带」的包各给
  一条警告（`InstalledPlugin.warnings` 和清单里）；`inspect` 多返回 `uninstalledDependencies`；
  `loadPlugin` 因为缺的正是声明的包而失败时，在同一个错误对象的 `message` 末尾追加一句提示。实现和
  导出在 `src/plugin/dependencies.ts`；用例在 `__tests__/plugin/dependencies.test.ts`、
  `__tests__/plugin/installer/dependencies.test.ts`、`__tests__/plugin/plugin-loader-dependencies.test.ts`。

### ③ CI — 已做（PR #3、#9、#14；#14 的提交随 #18 进的 `master`）

- PR 和 push：Node 20 / 22 / 24 各跑 `build`、`typecheck`、`lint`、`test`，最后跑 `test:artifact`——
  用 `dist/` 在纯 Node 进程里加载 TS / ESM / CJS 三种插件，再用 `installDependencies: true` 装一个带依赖的
  插件（依赖是当场 `npm pack` 的 tarball，不出网）并运行它的命令。Vitest 读不到 `dist/`，产物只能这样验。
- 同一次 CI 还有五个 `Scaffold <模板>` 任务（PR #21）：用构建出的 `create-xcli` 生成项目，第二次必须
  拒绝且什么都不写，`npm install`（框架用本仓库 `npm pack` 出来的包，不从 registry 取），再
  `npm run build`（插件模板改为类型检查）和 `node <bin> --help`。脚本是
  `scripts/artifact-smoke/scaffold.mjs`，每个任务联网装一个模板的依赖。
- 同一次 CI 还有一个任务 `Installer sources against the public network`：跑 `pnpm run test:live`，**出公网**——
  安装器的每种来源对着真的公网走一遍（公有 GitHub、npm registry、jsDelivr）。不要密钥也不要 token，
  都是公开地址；拿不到网就失败，不跳过。用例在 `__tests__/live/`。
- 发版：`.github/workflows/publish.yml`，推 `v<版本号>` tag 发 core，推 `create-xcli-v<版本号>` tag 发
  `create-xcli`，tag 必须等于各自 `package.json` 的版本。走 npm Trusted Publishing（OIDC），
  **没有、也不要配 `NPM_TOKEN`**。

### ④ 发版 — 已做；以后怎么发

- **已发布**（2026-12-05，都带 provenance）：`0.19.2`，tag `v0.19.2` 打在 `c1dbad8`（#18 的合并提交；
  代码同 npm 上的 0.19.1，`dist/index.js` 逐字节相同）——它验证了 npm 的 Trusted Publisher 连接；
  `0.20.0`，tag `v0.20.0` 打在 `eff70c1`。`dyyz1993/mpage` 已先停发这个包
  （`dyyz1993/mpage#71`，`6f6a54e`）。
- **`0.21.0` 已发布**（2026-12-05 22:13，tag `v0.21.0` 打在 `bae92d7`，带 provenance）：#21、#22、#24
  都在里面。从 registry 核对过：tarball 的 sha1 / sha512 与 registry 一致，5 个文件，0.20.0 的 164 个
  导出都在（多了一个 `CORE_VERSION`），装进干净目录跑产物冒烟 10 项全过，用它生成的项目从 registry
  装到 0.21.0、能构建、能跑。发布后 npm 花了约 4 分钟才可见，比前两次慢。
- **`create-xcli` `0.4.0` 已发布**（2026-12-06 09:50，tag `create-xcli-v0.4.0` 打在 `bae92d7`，带 provenance）。
  它是这个包第一个能从 npm 装上的版本（0.1.0–0.3.0 的依赖是 `workspace:*`，装不上）。第一次发布尝试
  因 npm 上没配 Trusted Publisher 被 `404` 拒；2026-12-06 上午配好 Trusted Publisher（网页自动化，
  owner 完成了两次 2FA 验证）后 `gh run rerun 47529909633` 重跑即过。**注意：保存 Trusted Publisher
  这一步 npm 也要再验一次 2FA，且首次提交就会触发**——CI 的 OIDC 发布本身不要 OTP。从 registry 核对过：
  `latest=0.4.0`、provenance 在、gitHead 指向 tag 提交、shasum 与 dry-run 一致，空目录
  `npm install create-xcli@0.4.0` 成功。
- **`0.22.0` 已发布**（2026-12-06 11:57，tag `v0.22.0` 打在 `efa3f36`，#34 的合并提交，带 provenance）：
  #27–#34 都在里面，加载器和安装器的行为有变（§2① 末尾的那一块）。发之前 dry run 两个包各跑一次
  （`47605398630`、`47605404412`），各只跑了自己的任务；发布是 `47605664463`。从 registry 核对过，
  23 项全过：`latest=0.22.0`、gitHead 指向 tag 提交、sha1 / sha512 与 registry 和发布日志一致、5 个
  文件同 0.21.0（打包 264.8 → 267.7 kB）、空目录 `npm install` 成功、165 个导出与 0.21.0 相同（没丢
  也没加）、产物冒烟 10 项全过、这次发版带的行为 10 项全过（其中 3 项走公网）。`dist/index.js` 和
  `dist/index.d.ts` 与本机对同一棵树的构建逐字节相同。发布后一两分钟 registry 就能查到。
- **`create-xcli` `0.5.0` 已发布**（2026-12-06 12:01，tag `create-xcli-v0.5.0` 打在 `efa3f36`，带
  provenance；发布是 `47605978782`）：依赖 `^0.22.0`。从 registry 核对过，跑了的 13 项全过（另 2 项是
  构建，见下）：`latest=0.5.0`、gitHead 指向 tag 提交、shasum 与发布日志一致、空目录 `npm install`
  成功；真实的 `npm create xcli@0.5.0 acme-demo -- --template base` 生成的项目依赖 `^0.22.0`，第二次
  运行什么都不写，生成的项目从 registry 装到 core 0.22.0；`npm create xcli@latest` 也照 README 跑了
  一遍。**没做的**：生成的项目的 `npm run build` 和 `--help` 这次没在本机跑（两次都过了 §3 那条线：
  1 分钟负载 27；稍后降到 13 时交换区还占 10 GB）。能顶上的一部分：同一个提交 CI 的五个
  `Scaffold <模板>` 任务是绿的，用的是本仓库 `npm pack` 出来的包；registry 上那份 core 的
  `dist/index.js`、`dist/index.d.ts` 与本机对同一棵树的构建逐字节相同。没盖住的只剩「用 registry 上的
  两个包生成、安装之后那一次 `tsc`」。
- **`0.23.0` 已发布**（2026-12-06 16:16，tag `v0.23.0` 打在 `a26e0d2`，#39 的合并提交，带 provenance；
  发布是 `47626864327`）：#36、#37、#38 都在里面。dry run 两个包各一次（`47626652935`、`47626656272`），
  各只跑了自己的任务。从 registry 核对过，29 项全过：`latest=0.23.0`、gitHead 指向 tag 提交、
  sha1 / sha512 一致、5 个文件同 0.22.0、173 个导出（0.22.0 的 165 个全在，新增 `PluginDependenciesFailedError`
  和 7 个依赖 helper）、产物冒烟 15 项对着已装副本全过、15 条行为检查全过（其中 3 项走公网）；依赖开关的
  5 条新检查先用发布版 0.22.0 逐条证红。发版核对脚本这轮补了三样，都记进了账本：tarball 上 CDN 比元数据
  晚约 4 分半，脚本要先轮询它；调 `product.mjs` 要带上 CI 传的 `SMOKE_PACKAGE`（少了它 `npm pack undefined`
  会从 registry 拉一个真叫 `undefined` 的包）；脚本里每次 npm 调用都钉 `--registry`（项目上一级的 `.npmrc`
  管不到项目里的 `npm install`，机器的用户配置是 npmmirror，会 `ETARGET`）。
- **`create-xcli` `0.6.0` 已发布**（2026-12-06 16:26，tag `create-xcli-v0.6.0` 打在 `a26e0d2`，带
  provenance；发布是 `47627769033`）：依赖 `^0.23.0`（lockfile 只动了那一条 specifier）。从 registry
  核对过，13 项全过：`latest=0.6.0`、gitHead 指向 tag 提交、shasum 一致、空目录 `npm install` 成功；
  真实的 `npm create xcli@0.6.0 acme-demo -- --template base` 生成的项目依赖 `^0.23.0`，第二次运行
  什么都不写，生成的项目从 registry 装到 core 0.23.0；前两轮核对里负载在线上（94、65.8，§3 那条线是
  18），build 和 `--help` 排了一个「等负载降到线下就补跑」的循环，16:42 负载 11.5 时补跑完成：15 项
  全过，`npm run build` 和 `--help` 都真跑了。
- 发一个版本 = 推 `v<版本号>` tag，tag 必须指向 `package.json` 里正是这个版本的提交。它触发
  `.github/workflows/publish.yml`，走 npm Trusted Publishing（OIDC）——**没有、也不要配 `NPM_TOKEN`**，
  也不要给 `actions/setup-node` 传 `token`。那份日志里的 `NODE_AUTH_TOKEN: XXXXX-XXXX-…` 是
  setup-node 写的占位串，不是密钥；npm 会先用 OIDC 换到的 token 覆盖它。
- 发之前：版本号和 `CHANGELOG.md` 改好并合进 `master`；**先手动跑一次 `publish.yml` 的 dry run**
  （`package` 选 core、create-xcli 各一次，`--ref master`），读日志确认该跑的那个任务跑了、包清单对。
  `publish.yml` 不在 PR 的 CI 里触发，改过它尤其要跑。dry run 走不到鉴权那一步，证明不了连接。
- **推 tag 就是对外发版，必须 owner 在当前会话里明确放行。不要绕。**
- 发之后：读 Publish 那一步的日志（成功时有一行 `Signed provenance statement`）；再从 npm 下载
  tarball 核对哈希，并像产品那样在干净目录里 `npm install` 它、按包名 import 一次。本地 `npm view`
  可能有缓存，以 registry 为准（`curl -s https://registry.npmjs.org/@dyyz1993%2fxcli-core`）。
- 发任何版本之前先核对：要发的树必须包含 npm 上现有版本已有的东西。
- **两个包，两种 tag**（PR #21）：`v<版本号>` 发 core（根 `package.json`），`create-xcli-v<版本号>` 发
  `create-xcli`（`packages/create-xcli/package.json`）；每个任务只认自己的前缀，tag 不等于自己
  `package.json` 的版本就在发布前停。**先发 core**，等 npm 上能装到了，再推 `create-xcli` 的 tag：
  它依赖 `^<core 的 major.minor>.0`。两个包各要 owner 一句放行。
- **core 的版本号有两处**：根 `package.json` 和 `src/version.ts`。打包产物读不到 package.json，所以
  `CORE_VERSION` 写在源码里；两处不一致时 `__tests__/unit/version.test.ts` 失败，产物冒烟还会从
  构建里读回来核对。升版本号两处一起改。
- **npm 的 Trusted Publisher 按包配置，两个包的都配好并验证过了**：同一个仓库、同一个 `publish.yml`、
  不声明 environment（`create-xcli` 的那条是 2026-12-06 上午配的，经过见上）。它以前是从 mpage
  用 token 发的，那个 token 不要搬过来。
- npm 上现有的 `create-xcli`（0.1.0–0.3.0）**全都装不上**：清单里的依赖是 `workspace:*`（实测
  `npm install create-xcli@0.3.0` → `EUNSUPPORTEDPROTOCOL`）。本仓库里它的依赖写的是普通范围，
  `pnpm-workspace.yaml` 的 `linkWorkspacePackages` 让 pnpm 在仓库内把它解析到根上那份。
- `dyyz1993/mpage` 已于 2026-12-05 21:47 归档（只读），归档前做了什么见 §5。

### ⑤ 已知的小尾巴（都没做，要动就单独立 PR）

- 根上的 `pnpm run typecheck` 只查 `src/`（`tsconfig.json` 的 `include`），根上的测试文件没有被类型
  检查；`packages/create-xcli` 连它的测试一起查。
- 框架里还留着几处浏览器领域的东西：RC 配置里的 `browser.executablePath` 和 `getChromiumPath`、
  `CommandContext` 上的 `cdpEndpoint` / `waitForHuman` / `detectAntiBot`、脚手架模板 `browser`。
  下游在用，删之前先问。
- 安装器不认 `.zip`，只认 tarball（`.tgz` / `.tar.gz` / `.tar`）。
- 严格模式只看元数据键在不在：`"xcli": {}` 也通过。要不要它要求特定的键，owner 还没定。
- `xcli` 元数据字段没有成文的 schema，`minimal-plugin` 脚手架模板生成的 `package.json` 里也不写它。
- `minimal-plugin` 模板生成的 `package.json` 什么依赖都不声明，`index.ts` 却 import 框架的类型和 `zod/v4`。
  CI 的 Scaffold 任务是绿的，因为 `scripts/artifact-smoke/scaffold.mjs` 自己用 `npm install --no-save <本仓库
  的 tarball>` 把框架放进了生成目录，并且对没有这一项的模板跳过了「package.json 依赖框架」那条检查
  （`if (range)`）。真实用户拿到的不行：`npm create xcli -- --template minimal-plugin` 之后 `npm install`
  装到 0 个包，类型检查报 `Cannot find module`（实测 `create-xcli` 0.6.0，2026-12-07）。插件该怎么声明对
  框架的依赖（`peerDependencies` 还是 `devDependencies`、写什么范围）要 owner 定；定了连同 `xcli` 元数据
  字段一起写进模板，并把那条检查改成对插件模板也成立。
- `__tests__/unit/daemon/ws-server-branches.test.ts` 的 "handles invalid JSON message format" 是个不
  稳定的用例（测试里的竞态；实测约十次红一次）。修在另一个 PR 里，合进来就删掉这一行。
- 测试每跑一次会在系统临时目录留下几十个空目录，不清理；个别测试会往真实的 HOME 写
  （`~/.test-cli/cache/…`）。新写的测试用 `vi.stubEnv('HOME', …)`，并自己清掉自己建的目录。
- `metadataField` 默认 `'xcli'`，`createDebugHost()` 不传 `storageDir` 时用 `tmpdir()/xcli-debug`：
  这是框架自己的名字，不是产品名，暂时保留。

### ⑥ 脚手架 — 已做（PR #21）

- 模板在 core 里（`src/scaffold/templates/`，五个：`base` `minimal-plugin` `browser` `database`
  `api`）；`create-xcli` 只是包在外面的一层命令行（`packages/create-xcli/`）。
- 模板生成的项目依赖 `{{coreRange}}`：`^<core 的 major.minor>.0`，由 `CORE_VERSION` 得来。以前各模板
  自己写范围，生成的项目依赖的是几个月前的框架。
- `create-xcli` 的行为：不传 `--force` 时目标目录非空就什么都不写（每个模板都会替换它点名的每一个
  文件）；`generateProject` 拒绝不是目录名的项目名；"下一步"只列生成的包真有的脚本。
- 护栏：`__tests__/unit/scaffold.test.ts`（引擎 + 五个模板，生成的脚本逐个解析）、
  `__tests__/unit/version.test.ts`、CI 里每个模板一个端到端任务（§2③）。写引擎的测试时注意：
  `generate` 的 `targetDir` **就是项目目录**，往同一个目录生成两次，第二次全算"覆盖"、`files` 为空。
- browser 模板生成的 `src/commands/index.ts` 曾一直被截断到第 16 行、编译不过（模板字符串里有个没转义
  的反引号），是端到端第一次跑时发现的。
- npm 上 0.1.0–0.3.0 装不上（`workspace:*` 依赖）；修好的 `0.4.0` 已发布（2026-12-06，§2④），
  `npm create xcli@latest` 从此可用。

## 3. 日常工作方式

```bash
pnpm install            # 本仓库用 pnpm（lockfile 已入库；npm install 会撞 arborist 的 bug）
pnpm run build          # tsup → dist/；再建 packages/create-xcli
pnpm run typecheck      # 根的 src/，和 packages/create-xcli（含它的测试）
pnpm run lint           # eslint + prettier，覆盖 src/、__tests__/、packages/create-xcli、scripts/
pnpm run test           # vitest，94 个文件 / 2118 条（根 + packages/create-xcli）；CI 在 a26e0d2 上三个 Node 版本报的都是这个数
pnpm run test:artifact  # 要先 build；用 dist/ 起一个产品，加载三种插件
pnpm run test:scaffold  # 要先 build、要联网；五个模板各生成一个项目，装、建、跑（CI 里每个模板一个任务）
pnpm run test:live      # 出公网（公有 GitHub、npm registry、jsDelivr）；安装器对真地址跑，1~3 分钟，不在 pnpm run test 里
```

- 四项全绿再提 PR；commit 首行 ≤ 80 字符，类型前缀（feat/fix/docs/chore/refactor/test）。
- `.github/workflows/*.yml` 在单元测试里解析（`__tests__/unit/workflows.test.ts`）：`publish.yml` 不在
  PR 的 CI 里跑，2026-12-05 曾带着一个以 `@` 开头、没加引号的任务名合进 `master`（YAML 不允许），每次推
  `master` 都记一次失败的运行，直到推 tag 前核对才发现。本机装了 `actionlint`，改工作流文件时跑一下。
- 在 worktree 里不要跑 `pnpm`：那里的 `node_modules` 是指向主检出的软链，直接用 `node_modules/.bin/<tool>`。
  - prettier / eslint 要**在 worktree 目录里**跑：从别处拿绝对路径跑，主检出的 `.gitignore` 里那行 `tmp/`
    会让 prettier 静默跳过 `/tmp` 下的所有文件，报"All matched files use Prettier code style"却什么都没查。
  - 要在 worktree 里跑 `packages/create-xcli` 的测试，把
    `packages/create-xcli/node_modules/@dyyz1993/xcli-core` 链到一个替身目录（一个 `package.json` 加一个
    `export * from '<worktree>/src/index.ts'` 的 `index.ts`），这个路径是 git 忽略的。lockfile 用
    `pnpm install --lockfile-only` 更新（在软链 `node_modules` 之前跑）。
- **不在本机起浏览器。** 本仓库的测试都不起浏览器，保持这样——需要真浏览器的测试不属于框架。
- 本机是远程桌面 + CI 机：`uptime` 1 分钟负载 > 18 时不要在本机构建或跑全量测试，交给 CI。
- 进程清理只用 PID，不按名字 kill。
- **测试不依赖任何产品的插件目录**：用 `__tests__/fixtures/` 里的夹具插件（已有 `simple-plugin`
  `js-plugin` `debug-host-plugin` 等）。`debug-host.test.ts` 曾经去另一个仓库的 `.xcli/plugins` 加载
  站点插件，那是反面教材。

## 4. 不要做的事

- 不改任何下游产品的仓库。`dyyz1993/mpage` 已归档、只读，不要再动它（要改得先由 owner 取消归档）
- 不新增任何基于产品名的默认路径；不在仓库里写任何下游产品的名字
- 不在本仓库放站点插件——那是产品/插件仓库的事；这里只有框架、脚手架模板和脚手架包
  （`packages/create-xcli`）
- 包名不改（`@dyyz1993/xcli-core`）

## 5. 相关仓库

| 仓库 | 关系 |
|---|---|
| `dyyz1993/mpage` | 本仓库的来源，2026-12-05 21:47 归档，`master` 停在 `19317c7`。归档前做完的：停发 core（`#71`）；README 顶上的迁址说明（`#72`）；把 owner 本地没推的提交推上去——`e3985ce`（npm 上 0.19.1 的 `gitHead`，用合并的方式，sha 不变）和 `feat/run-daemon-host` 上的两个；关掉最后一条 issue（`#70`，`killAllDaemon` 的 ENOENT，修在本仓库 #22）。`create-xcli` 是 2026-12-05 从它的 `packages/create-xcli` 搬来的（#21）。它的仓库描述没来得及改（归档后只读），README 顶部有迁址说明 |
| 各下游产品的仓库 | 自己的那份安装器和 `.xcli` 路径在 core 0.20.0 发布后删除；由它们各自的会话负责，本仓库的 Agent 不碰 |
| `dyyz1993/xcli-framework` `dyyz1993/xcli-v2` | 2026-05-03 的废弃实验（core 0.3.0），不要用、不要覆盖 |
