# @dyyz1993/xcli-core

A domain-agnostic framework for building plugin-based CLI applications.

[![npm version](https://img.shields.io/npm/v/@dyyz1993/xcli-core.svg)](https://www.npmjs.com/package/@dyyz1993/xcli-core)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## What it provides

- **Plugin system** — plugins are TypeScript or JavaScript modules, loaded directly with [jiti](https://github.com/unjs/jiti)
- **Command registration** — Zod schemas validate parameters and results
- **Scope** — named scopes with a guard and context injection that run before a handler
- **Session** — session store, manager and pluggable persistence
- **Daemon** — a detached host process with worker pools and RPC
- **WebSocket** — server and client for real-time communication
- **Output formatting** — text, JSON and YAML from one result value
- **Scaffolding** — file templates with variables
- **RC configuration** — `config.json` with environment variable overrides

## Installation

```bash
npm install @dyyz1993/xcli-core
```

Requires Node.js 20 or newer.

## Start from a template

[`create-xcli`](./packages/create-xcli/README.md) scaffolds a project on this
framework (it needs `create-xcli` 0.4.0 or newer):

```bash
npm create xcli@latest my-cli
npm create xcli@latest my-api -- --template api
```

The templates are `base` (an empty CLI), `minimal-plugin`, `browser`, `database`
and `api`. A generated project depends on the version of this framework that
generated it.

## Minimal example

The CLI entry point creates a `Core`, loads plugins from the directories it
chooses, and runs the command line through the built-in middleware pipeline.

```typescript
import os from 'node:os';
import path from 'node:path';
import { Core } from '@dyyz1993/xcli-core';

const pluginDirs = [path.join(os.homedir(), '.acme', 'plugins')];

const core = new Core({
  name: 'acme',
  version: '1.0.0',
  description: 'Acme command line tool',
  configDirName: '.acme',
  envPrefix: 'ACME',
  pluginDirs,
});

await core.loader.scanAndLoad(pluginDirs);

process.exitCode = await core.run(process.argv.slice(2));
```

A plugin is a module whose default export receives the plugin API. Each
directory is scanned for sub-directories with an `index.ts` or `index.js`, and
for loose `.ts` / `.js` files.

```typescript
import { ok } from '@dyyz1993/xcli-core';
import type { XCLIAPI } from '@dyyz1993/xcli-core';
import { z } from 'zod/v4';

export default function (cli: XCLIAPI): void {
  const site = cli.createSite({ name: 'hello' });

  site.command('greet', {
    description: 'Greet someone',
    scope: 'resource',
    parameters: z.object({ name: z.string().default('World') }),
    result: z.object({ message: z.string() }),
    handler: async (params) => ok({ message: `Hello, ${params.name}!` }),
  });
}
```

```text
$ acme greet --name Ada
message: Hello, Ada!
$ acme greet --name Ada --json
{
  "message": "Hello, Ada!"
}
```

Handlers return a `CommandResult` built with `ok()` or `fail()`; `--json` and
`--yaml` switch the output format.

To call plugin commands from code instead of a shell, use a debug host. It
scans nothing unless `pluginDirs` is given.

```typescript
import os from 'node:os';
import path from 'node:path';
import { createDebugHost } from '@dyyz1993/xcli-core';

const host = createDebugHost({
  cliName: 'acme',
  pluginDirs: [path.join(os.homedir(), '.acme', 'plugins')],
});

const hello = await host.load<{ greet: { params: { name?: string }; result: unknown } }>(
  'hello'
);
const result = await hello.exec('greet', { name: 'Ada' });
```

## Directories are passed in by the caller

The framework ships no default directory. It does not derive one from its own
name, and it never guesses a path: when a directory is not supplied, the
capability is unavailable and says so.

- `CoreConfig.configDirName` is required. `Core` derives `configDir`,
  `sessionDir` and `storageDir` from it, and `createPaths(config)` returns the
  same paths.
- `pluginDirs` is the caller's list. `createDebugHost()` without `pluginDirs`
  scans nothing, and loading a plugin by name then throws; loading by absolute
  path still works.
- `new FileSessionPersistence(baseDir)` throws without `baseDir`.
- Archive functions (`saveArchive`, `loadArchive`, `listArchives`,
  `searchArchives`, `diffArchives`, `appendCommandToArchive`) throw until
  `configureArchiveStore({ archiveDir })` has been called.
- Daemon functions take a `configDir`; RC configuration functions take a
  `{ configDir, envPrefix? }` source.

```typescript
import os from 'node:os';
import path from 'node:path';
import {
  configureArchiveStore,
  FileSessionPersistence,
  SessionManager,
} from '@dyyz1993/xcli-core';

const configDir = path.join(os.homedir(), '.acme');

const manager = new SessionManager().setPersistence(
  new FileSessionPersistence(path.join(configDir, 'sessions'))
);
configureArchiveStore({ archiveDir: path.join(configDir, 'archives') });
```

## Core concepts

### Plugin system

A plugin's default export is a function that receives an `XCLIAPI`. It may be
`async`: the loader awaits it, so loading finishes only when it has. The API
creates a site with `createSite(config)`, registers commands with
`site.command(name, config)` or nested groups with `site.group(name)`, and
exposes `registerCommand`, `registerFlag`, `registerTool`, `overrideTool`,
`onLoad`, `onUnload` and `onEvent`. The plugin also owns login and logout
handlers (`site.login`, `site.logout`).

`PluginLoader` loads `.ts` files with jiti and `.js` files with a dynamic
import. `scanAndLoad(dirs, options?)` scans the directories in order and
returns `{ loaded, failed, skipped }`; when two directories hold a plugin with
the same name, `priority` decides (`'first-wins'` by default, `'last-wins'`
to prefer the later directory). `loadFromFunction(setup)` registers commands
without a file. Details are in [Plugin System](./docs/plugin-system.md).

### Installing plugins

`PluginInstaller` installs plugins into one directory from every kind of
source alike — a git repository or a directory inside one, an npm package from
a public or private registry, a tarball or a file over `https`, a directory on
this machine, an entry of a static index, or a source kind the product
registers itself:

```typescript
import { PluginInstaller } from '@dyyz1993/xcli-core';

const installer = new PluginInstaller({ pluginsDir, productName: 'acme' });

const plugin = await installer.install('github:acme/greet'); // or '@acme/greet', './greet', …
await core.loader.loadPlugin(plugin.path);
```

Each install is checked and passes the access gate before it is moved into
place, and a manifest next to the plugins records where each one came from.
An installed plugin can import the framework by name and use `zod` from
wherever it was installed; installing links both into the plugins directory.
Sources, several plugins in one repository, source kinds of your own and the
errors are in [Plugin Installer](./docs/plugin-installer.md).

### Commands and pipeline

`core.run(argv)` passes the arguments through a middleware pipeline: version,
help, command resolution, parameter parsing, context build, scope guard, login
guard, hooks, handler and result. `core.use(middleware)` inserts a middleware
before the handler, `core.extendContext(extender)` adds members to every
`CommandContext`, and `core.registerHooks({ beforeCommand, afterCommand })`
runs code around handlers. `parseArgs`, `coerceCliArgs` and `buildInputSchema`
are exported for hosts that parse arguments themselves.

### Scope

`core.registerScope(definition)` registers a `ScopeDefinition`. A command's
`scope` names such a definition. Before the handler runs, the definition's
`guard` is called; if it returns a string, the command is rejected with that
message. Whatever `inject` returns is merged into the command context.

```typescript
import { Core } from '@dyyz1993/xcli-core';

const core = new Core({
  name: 'acme',
  version: '1.0.0',
  description: 'Acme command line tool',
  configDirName: '.acme',
  envPrefix: 'ACME',
  pluginDirs: [],
});

core.registerScope({
  name: 'resource',
  description: 'Operations on one resource',
  levels: [
    { name: 'org', description: 'Organization level', order: 0 },
    { name: 'project', description: 'Project level', order: 1 },
    { name: 'resource', description: 'Resource level', order: 2 },
  ],
  guard: (ctx) => (ctx.cwd === '/' ? 'Not inside a project' : null),
});
```

`ScopeRegistry` is also exported on its own for hosts that track scoped
commands without a `Core`.

### Session

`SessionManager` keeps sessions in memory, with optional persistence
(`setPersistence`) and lifecycle hooks (`setLifecycle`). `createSession(name,
config)` throws when the name exists; `findOrRestore(name)` falls back to the
persistence adapter. `SessionPersistence` is an interface, so hosts can supply
their own backend. The module-level store (`sessions`, `createSessionMeta`,
`findSession`, `listSessions`, `removeSession`, `getSession`,
`clearAllSessions`) is in-memory only. See [Session Management](./docs/session-management.md).

### Daemon

`startDaemon({ configDir, workerEntryPath })` spawns a detached Node process
running the worker entry with `--daemon`, and resolves to `{ port, pid }`. The
entry calls `runDaemonHost(config)` on the daemon side and defines the worker
entry point (`init`, `execute`, `destroy`). `isDaemonRunning(config)`,
`getDaemonStatus(config)` and `stopDaemon(config)` take the same `configDir`.
`ensureDaemon` and `daemonRpc` start the daemon on demand and call it over
HTTP. `WorkerManager` manages the worker pool. See [Daemon Management](./docs/daemon-management.md).

### WebSocket

`WSServer` listens on a port and pushes messages to channels;
`WSClient` connects to it.

```typescript
import { WSServer } from '@dyyz1993/xcli-core';

const server = new WSServer({ port: 9230 });

await server.start();
server.broadcast('job-1', { progress: 50 });
await server.stop();
```

`startWSServer` / `stopWSServer` / `getWSServer` manage one shared server
instance. See [WebSocket Integration](./docs/websocket.md).

### Output formatting

`outputFormatter.format(data, { mode, color, emoji })` renders any value as
`text`, `json` or `yaml`. Handlers add hints to the result with `ctx.tips`,
and `generateTips` turns a failure into troubleshooting hints.

### Scaffolding

`ScaffoldEngine` renders a `ScaffoldTemplate`: files with `{{variable}}`
placeholders, a variable list with defaults and validation, and an optional
`postGenerate` hook. Five templates are bundled — `base`, `minimal-plugin`,
`browser`, `database` and `api` — and `create-xcli` offers them as
`npm create xcli`.

Every template gets these variables filled in: `projectName`, `ProjectName`,
`project-name`, `year`, `date`, and `coreRange`, the range of this package that
a generated project depends on. `coreRange` is made from `CORE_VERSION`, the
version of the package that is running.

```typescript
import path from 'node:path';
import { MINIMAL_PLUGIN_TEMPLATE, ScaffoldEngine } from '@dyyz1993/xcli-core';

const engine = new ScaffoldEngine();
engine.registerTemplate(MINIMAL_PLUGIN_TEMPLATE);

// `targetDir` is the project directory itself; without it the project is
// made in the working directory.
const generated = await engine.generate('minimal-plugin', 'hello', {
  targetDir: path.join('plugins', 'hello'),
});
```

### RC configuration

`loadConfig(source)` reads `<configDir>/config.json`; `saveConfig` writes it.
`getEffectiveValue(source, key)` checks the environment variable first and the
file second. Keys are the ones registered in `CONFIG_KEY_MAP`, and the variable
name is built from the source's `envPrefix`, for example `ACME_DAEMON_PORT` for
`daemon.port`.

## Documentation

- [Architecture](./docs/architecture.md)
- [Plugin System](./docs/plugin-system.md)
- [Plugin Installer](./docs/plugin-installer.md)
- [Session Management](./docs/session-management.md)
- [Daemon Management](./docs/daemon-management.md)
- [WebSocket Integration](./docs/websocket.md)

## Development

The repository uses pnpm and holds two packages: this one at the root and
[`create-xcli`](./packages/create-xcli/README.md) under `packages/`. All four
checks must pass before a pull request, and they cover both packages.

```bash
pnpm install
pnpm run build
pnpm run typecheck
pnpm run lint
pnpm run test
```

`pnpm run lint` runs ESLint and `prettier --check` over `src/`, `__tests__/`,
`packages/create-xcli/` and `scripts/`. CI also scaffolds every template with
the built `create-xcli`, then installs, builds and runs what it made
(`pnpm run test:scaffold` does the same locally; it needs the network).

Questions and bug reports: [GitHub Issues](https://github.com/dyyz1993/xcli/issues).

## License

MIT
