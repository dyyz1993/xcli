# Plugin System

Guide to developing plugins for @dyyz1993/xcli-core.

## Overview

The plugin system provides:

- **TypeScript Support** — Full TypeScript with jiti compilation
- **Hot Reload** — Load and reload plugins without restart
- **Command Registration** — Define commands with Zod validation
- **Site Creation** — Create site-specific plugins
- **Event Handlers** — Register login/logout hooks
- **Storage Integration** — Per-plugin key-value storage

## Plugin Structure

The module's default export is its setup function, and that is all a plugin
has to be. A module whose default export is not a function (an object, or
nothing) fails to load: `loadPlugin` rejects, the plugin's status is `error`,
and a scan lists it under `failed`.

### Basic Plugin

```
my-plugin/
├── index.ts          # Plugin entry (required)
├── package.json      # Package config (required)
└── README.md         # Documentation (recommended)
```

### index.ts

```typescript
import type { XCLIAPI } from '@dyyz1993/xcli-core';
import { z } from 'zod';

export default function (xcli: XCLIAPI): void {
  const site = xcli.createSite({
    name: 'my-plugin',
    url: 'https://example.com',
    description: 'My awesome plugin',
  });

  site.command('hello', {
    description: 'Say hello',
    scope: 'project',
    parameters: z.object({
      name: z.string().default('World'),
    }),
    examples: [
      { cmd: 'xcli hello', description: 'Say hello to World' },
      { cmd: 'xcli hello --name Alice', description: 'Say hello to Alice' },
    ],
    handler: async (params, ctx) => {
      return {
        ok: true,
        message: `Hello, ${params.name}!`,
      };
    },
  });
}
```

### package.json

```json
{
  "name": "xcli-plugin-my-plugin",
  "version": "1.0.0",
  "description": "My awesome xcli plugin",
  "main": "index.ts",
  "keywords": ["xcli", "plugin", "my-plugin"],
  "author": "Your Name",
  "license": "MIT"
}
```

## XCLIAPI

The `XCLIAPI` object provides methods for plugin development.

### createSite

Create a site for plugin commands.

```typescript
const site = xcli.createSite({
  name: string;           // Plugin/site name
  url?: string;           // Target URL (optional)
  description?: string;    // Plugin description
  requiresLogin?: boolean; // Requires login flag
});

// Returns SiteBuilder instance
```

## SiteBuilder

The `SiteBuilder` provides methods for registering commands and handlers.

### command

Register a command.

```typescript
site.command('command-name', {
  description?: string;           // Command description
  scope?: CommandScope;           // Execution scope
  parameters?: ZodType;          // Parameter schema
  result?: ZodType;              // Result schema
  examples?: Example[];           // Usage examples
  handler: CommandHandler;        // Command handler
});
```

### Example: Multiple Commands

```typescript
export default function (xcli: XCLIAPI): void {
  const site = xcli.createSite({
    name: 'calculator',
    description: 'Simple calculator plugin',
  });

  // Add command
  site.command('add', {
    description: 'Add two numbers',
    scope: 'project',
    parameters: z.object({
      a: z.number(),
      b: z.number(),
    }),
    handler: async (params) => {
      return {
        ok: true,
        result: params.a + params.b,
      };
    },
  });

  // Subtract command
  site.command('subtract', {
    description: 'Subtract two numbers',
    scope: 'project',
    parameters: z.object({
      a: z.number(),
      b: z.number(),
    }),
    handler: async (params) => {
      return {
        ok: true,
        result: params.a - params.b,
      };
    },
  });

  // Multiply command
  site.command('multiply', {
    description: 'Multiply two numbers',
    scope: 'project',
    parameters: z.object({
      a: z.number(),
      b: z.number(),
    }),
    handler: async (params) => {
      return {
        ok: true,
        result: params.a * params.b,
      };
    },
  });
}
```

### login / logout

Register login/logout handlers.

```typescript
site.login(async (ctx) => {
  // Login logic
  console.log('Logging in...');

  // Save authentication state
  await ctx.storage.set('auth', { loggedIn: true, token: 'abc123' });
});

site.logout(async (ctx) => {
  // Logout logic
  console.log('Logging out...');

  // Clear authentication state
  await ctx.storage.delete('auth');
});
```

### Example: Browser Plugin with Login

```typescript
export default function (xcli: XCLIAPI): void {
  const site = xcli.createSite({
    name: 'github',
    url: 'https://github.com',
    description: 'GitHub automation plugin',
    requiresLogin: true,
  });

  // Login handler
  site.login(async (ctx) => {
    const page = (ctx as any).page;
    if (!page) return;

    await page.goto('https://github.com/login');
    await page.fill('#login_field', 'username');
    await page.fill('#password', 'password');
    await page.click('input[type="submit"]');
    await page.waitForURL('https://github.com/');

    await ctx.storage.set('github_auth', {
      loggedIn: true,
      at: Date.now(),
    });
  });

  // Logout handler
  site.logout(async (ctx) => {
    const page = (ctx as any).page;
    if (!page) return;

    await page.goto('https://github.com/logout');
    await ctx.storage.delete('github_auth');
  });

  // Get profile command
  site.command('get-profile', {
    description: 'Get GitHub profile',
    scope: 'page',
    handler: async (params, ctx) => {
      const page = (ctx as any).page;
      if (!page) {
        return { ok: false, error: 'No page available' };
      }

      const name = await page.$eval('.p-name', (el) => el.textContent);
      const bio = await page.$eval('.p-note', (el) => el.textContent);

      return {
        ok: true,
        data: { name, bio },
      };
    },
  });
}
```

## Command Handler

The command handler receives parameters and context.

### Signature

```typescript
type CommandHandler = (
  params: Record<string, unknown>,
  ctx: CommandContext
) => Promise<CommandResult>
```

### CommandContext

```typescript
interface CommandContext {
  sessionId?: string;              // Current session ID
  storage: StorageContext;         // Key-value storage
  output: OutputContext;           // Output utilities
  metadata?: Record<string, unknown>; // Custom metadata
}
```

### Example: Using Storage

```typescript
site.command('save-data', {
  description: 'Save data to storage',
  scope: 'project',
  parameters: z.object({
    key: z.string(),
    value: z.any(),
  }),
  handler: async (params, ctx) => {
    // Save to storage
    await ctx.storage.set(params.key, params.value);

    return {
      ok: true,
      message: `Saved ${params.key}`,
    };
  },
});

site.command('get-data', {
  description: 'Get data from storage',
  scope: 'project',
  parameters: z.object({
    key: z.string(),
  }),
  handler: async (params, ctx) => {
    // Get from storage
    const value = await ctx.storage.get(params.key);

    if (!value) {
      return {
        ok: false,
        error: `Key ${params.key} not found`,
      };
    }

    return {
      ok: true,
      data: { [params.key]: value },
    };
  },
});
```

### Example: Using Output

```typescript
site.command('search', {
  description: 'Search with progress',
  scope: 'project',
  parameters: z.object({
    query: z.string(),
  }),
  handler: async (params, ctx) => {
    // Output progress
    ctx.output.progress('Searching...', 0);

    // Simulate search
    await new Promise((resolve) => setTimeout(resolve, 1000));
    ctx.output.progress('Searching...', 50);

    await new Promise((resolve) => setTimeout(resolve, 1000));
    ctx.output.progress('Searching...', 100);

    return {
      ok: true,
      results: [
        { title: 'Result 1', url: 'https://example.com/1' },
        { title: 'Result 2', url: 'https://example.com/2' },
      ],
    };
  },
});
```

## Plugin Loading

### What a plugin can import

A plugin is loaded from its own directory, and Node looks its imports up from
there upwards — where neither the framework nor `zod` is. The framework makes
both available, and downloads nothing for it:

- **The framework, by name.** `import { fail, ok } from '@dyyz1993/xcli-core'`
  is the framework that is already running, not a second copy, whatever
  directory the plugin is in. A TypeScript plugin is handed it in memory; a
  JavaScript plugin resolves it through the plugins directory.
- **`zod`, and the rest the framework runs with.** Installing a plugin puts
  `node_modules/<package>` links in the plugins directory — to the framework
  and to the packages it depends on, as this process resolved them. A
  JavaScript plugin, `import { z } from 'zod'` in an ESM file or
  `require('zod')` in a CommonJS one, resolves them the ordinary way from
  there.

The installer puts the links there ([Plugin Installer](./plugin-installer.md)).
Loading from a plugins directory keeps the links that are there pointing at the
framework it runs — a product upgrade moves the framework — and adds none: a
directory without links is left as it is. A real directory of the same name is
never replaced, so what a product or npm put next to the plugins stands.
`linkPluginRuntime(dirs)` does the same on request.

Anything else a plugin imports is its own to bring, in its files or in its own
`node_modules`, or the product's to provide.

If your product publishes a package for the API — one that re-exports the
framework for plugins to import under the product's name — say so:

```typescript
import { Core } from '@dyyz1993/xcli-core';

const core = new Core({
  name: 'acme',
  version: '1.0.0',
  description: 'Acme command line tool',
  configDirName: '.acme',
  envPrefix: 'ACME',
  pluginDirs: [pluginsDir],
  pluginPackageName: '@acme/cli-sdk',
});
```

`import { fail } from '@acme/cli-sdk'` in a plugin is then the same running
framework, and `'@dyyz1993/xcli-core'` keeps working. `createDebugHost()` takes
`pluginPackageName` too.

### Loading Order

The framework has **no default plugin directories**: it never scans a path on
its own. Each product decides which directories it uses (typically a local
directory, a parent-directory one and a user-global one, all named after the
product) and passes that list to the loader. The list is scanned in order.

If two directories hold a plugin with the same name, `priority` decides:
`'first-wins'` (the default) keeps the one from the earlier directory and skips
the rest; `'last-wins'` loads every copy, the later one replacing the earlier.

### Manual Loading

```typescript
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Core, PluginLoader } from '@dyyz1993/xcli-core';

// A Core instance satisfies the CoreHost interface the loader needs
const core = new Core({
  name: 'my-cli',
  version: '1.0.0',
  description: 'My CLI',
  configDirName: '.my-cli',
  envPrefix: 'MY_CLI',
  pluginDirs: [],
});
const loader = new PluginLoader(core);

// Load single plugin (await it — loading is async). `loadPlugin` takes a
// plugin directory — its `index.ts`, or `index.js` when there is no such file
// — or an entry file. A relative path is resolved from the working directory.
const plugin = await loader.loadPlugin('./plugins/my-plugin');
console.log('Loaded plugin:', plugin.id);

// Scan and load all (await it too). Node does not expand `~`, so build the
// user-global path yourself; a directory that does not exist is skipped.
const plugins = await loader.scanAndLoad([
  './.my-cli/plugins',
  '../.my-cli/plugins',
  join(homedir(), '.my-cli', 'plugins'),
]);

console.log('Loaded plugins:', plugins.length);
```

### Loading in tests (DebugHost)

`DebugHost` follows the same rule: it needs `{ pluginDirs }` to load a plugin by
name, while an absolute path works without it.

```typescript
import { createDebugHost } from '@dyyz1993/xcli-core';

// By name — only searched in the directories you pass
const host = createDebugHost({ pluginDirs: ['./fixtures'] });
const handle = await host.load('my-plugin');

// By absolute path — no pluginDirs needed
const pathHost = createDebugHost();
const pathHandle = await pathHost.load('/abs/path/to/my-plugin/index.ts');
```

### Hot Reload

```typescript
import { PluginLoader } from '@dyyz1993/xcli-core';

// The loader takes the Core, as in "Manual Loading" above
const loader = new PluginLoader(core);

// Load plugin — loading is async, so await it
const plugin = await loader.loadPlugin('./plugins/my-plugin');

// Later, reload plugin by its id — this returns a promise too
await loader.reloadPlugin(plugin.id);
```

## Advanced Features

### Custom Result Schema

```typescript
import { z } from 'zod';

site.command('calculate', {
  description: 'Calculate something',
  scope: 'project',
  parameters: z.object({
    x: z.number(),
    y: z.number(),
  }),
  result: z.object({
    sum: z.number(),
    product: z.number(),
    difference: z.number(),
  }),
  handler: async (params) => {
    return {
      ok: true,
      sum: params.x + params.y,
      product: params.x * params.y,
      difference: params.x - params.y,
    };
  },
});
```

### Command Aliases

```typescript
// Create multiple commands with same handler
const calcHandler = async (params: any) => {
  const [a, b] = params.args || [];
  return { ok: true, result: a + b };
};

site.command('add', { handler: calcHandler });
site.command('plus', { handler: calcHandler });
site.command('sum', { handler: calcHandler });
```

### Conditional Commands

```typescript
site.command('admin-only', {
  description: 'Admin only command',
  scope: 'project',
  handler: async (params, ctx) => {
    const isAdmin = await ctx.storage.get('isAdmin');

    if (!isAdmin) {
      return {
        ok: false,
        error: 'Permission denied: admin only',
      };
    }

    return { ok: true, data: 'Secret admin data' };
  },
});
```

### Error Handling

```typescript
import { fail, ok } from '@dyyz1993/xcli-core';

site.command('risky-command', {
  description: 'Command that might fail',
  scope: 'project',
  handler: async (params) => {
    try {
      return ok(await riskyOperation(params));
    } catch (error) {
      return fail('Operation failed: ' + error.message);
    }
  },
});
```

A failed result makes the run exit with code 1 and says why on stderr, as an
error thrown from the handler does. In `--json` and `--yaml` mode the data
stays on stdout, where a script reads it. (Before 0.20.0 a failure was printed
like a success and exited with 0.)

### Async Initialization

```typescript
export default async function (xcli: XCLIAPI): Promise<void> {
  // Initialize plugin resources
  const config = await loadConfig();

  const site = xcli.createSite({
    name: 'async-plugin',
    description: 'Plugin with async init',
  });

  site.command('get-config', {
    description: 'Get loaded config',
    handler: () => ({ ok: true, config }),
  });
}
```

The loader waits for that promise. Everything the function registers, before
or after an `await`, is there when `loadPlugin` or `scanAndLoad` resolves. If
the function rejects, the plugin is one that failed to load: `loadPlugin`
rejects with the error, and `scanAndLoad` lists it under `failed`. Work that
runs for as long as the CLI does (a watcher, a connection) does not belong in
the default export, because loading waits for it. Start it in a command
handler or behind `onLoad`.

## Best Practices

### 1. Use Zod Schemas

```typescript
// Good
parameters: z.object({
  url: z.string().url(),
  timeout: z.number().min(0).optional(),
})

// Bad (no validation)
parameters: z.object({
  url: z.any(),
  timeout: z.any(),
})
```

### 2. Return Proper Results

```typescript
// Good
return {
  ok: true,
  data: { result: 'success' },
}

// Bad
return 'success'
```

### 3. Use Storage for State

```typescript
// Good
await ctx.storage.set('state', { count: 1 });
const state = await ctx.storage.get('state');

// Bad (global variable)
let state = { count: 1 };
```

### 4. Provide Examples

```typescript
site.command('search', {
  description: 'Search the web',
  examples: [
    {
      cmd: 'search --query "playwright"',
      description: 'Search for playwright',
    },
    {
      cmd: 'search --query "typescript" --limit 10',
      description: 'Search with limit',
    },
  ],
  handler: async (params) => { ... },
});
```

### 5. Handle Errors Gracefully

```typescript
import { fail } from '@dyyz1993/xcli-core';

site.command('fetch-data', {
  description: 'Fetch data from API',
  handler: async (params) => {
    try {
      const data = await fetchData(params.url);
      return { ok: true, data };
    } catch (error) {
      return fail(`Failed to fetch: ${error.message}`);
    }
  },
});
```

## Plugin Templates

Use scaffolding to create plugins. A new `ScaffoldEngine` has no templates:
register the built-in ones first. `generate` takes the **name** of a registered
template, not the template object:

```typescript
import {
  ScaffoldEngine,
  MINIMAL_PLUGIN_TEMPLATE,
  BROWSER_APP_TEMPLATE,
} from '@dyyz1993/xcli-core';

const engine = new ScaffoldEngine();
engine.registerTemplate(MINIMAL_PLUGIN_TEMPLATE); // name: 'minimal-plugin'
engine.registerTemplate(BROWSER_APP_TEMPLATE); // name: 'browser'

// The built-in templates are named 'base', 'minimal-plugin', 'browser',
// 'database' and 'api'. `generate(templateName, projectName, options)` returns
// { projectDir, files, skipped, overwritten }.

// Generate minimal plugin
await engine.generate('minimal-plugin', 'my-plugin', {
  targetDir: './my-plugin', // this is the project directory itself
  variables: {
    siteUrl: 'https://example.com',
  },
});

// Generate a plugin that drives a web page
await engine.generate('browser', 'browser-plugin', {
  targetDir: './browser-plugin',
  variables: {
    description: 'My browser plugin',
  },
});
```

`ScaffoldOptions` is `{ targetDir?, variables?, force?, skipPostGenerate? }`.
Without `targetDir`, the project goes to `path.join(process.cwd(),
projectName)`. `projectName` is passed as the second argument — it fills
`{{projectName}}` and does not go into `variables`.

## Testing Plugins

### Unit Testing

```typescript
import { describe, it, expect } from 'vitest';
import { Core } from '@dyyz1993/xcli-core';

describe('my-plugin', () => {
  it('should execute hello command', async () => {
    const core = new Core({ name: 'test' });

    core.command('hello', {
      description: 'Say hello',
      handler: async (params) => ({
        ok: true,
        message: `Hello, ${params.name || 'World'}!`,
      }),
    });

    const result = await core.execute('hello', { name: 'Alice' });

    expect(result.ok).toBe(true);
    expect(result.message).toBe('Hello, Alice!');
  });
});
```

## API Reference

### Types

#### XCLIAPI

```typescript
interface XCLIAPI {
  createSite(config: SiteConfig): SiteBuilder;
  registerCommand(name: string, definition: CommandDefinition): void;
  // ...
}
```

#### SiteConfig

```typescript
interface SiteConfig {
  name: string;
  url?: string;
  description?: string;
  requiresLogin?: boolean;
}
```

#### SiteBuilder

```typescript
interface SiteBuilder {
  command(name: string, definition: CommandDefinition): void;
  login(handler: EventHandler): void;
  logout(handler: EventHandler): void;
  // ...
}
```

#### CommandDefinition

```typescript
interface CommandDefinition {
  description?: string;
  scope?: CommandScope;
  parameters?: ZodType;
  result?: ZodType;
  examples?: Example[];
  handler: CommandHandler;
}
```

## See Also

- [Architecture](./architecture.md) — Framework architecture overview
- [Session Management](./session-management.md) — Session system guide
- [Daemon Management](./daemon-management.md) — Background process management
