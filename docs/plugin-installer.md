# Plugin Installer

Guide to installing plugins with `@dyyz1993/xcli-core`.

## What it is

`PluginInstaller` installs plugins into one directory, from every kind of
source alike:

| Source          | What it gets                                                                                    | Shorthand examples                                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git`           | a repository, or one directory inside one, at a branch, a tag or a commit                       | `github:acme/greet`, `github:acme/plugins/packages/greet@v1.2.0`, `https://git.example.com/acme/greet.git#main:src`, `git@git.example.com:acme/greet.git`                                                  |
| `npm`           | a package from a registry — the public one, or a private one the user's npm configuration knows | `@acme/greet`, `acme-greet@^2`, `acme-greet@next`                                                                                                                                                          |
| `url`           | a tarball, or one plugin file, over `https`                                                     | `https://example.com/greet.tgz`, `url:https://example.com/greet.js`, `https://github.com/acme/greet/archive/refs/tags/v1.0.0.tar.gz`, `https://github.com/acme/greet/releases/download/v1.0.0/greet-1.0.0.tgz` |
| `local`         | a directory on this machine                                                                     | `./greet`, `~/plugins/greet`, `/opt/greet`                                                                                                                                                                 |
| `index`         | an entry of a static index: a directory of a git repository                                     | `index:https://example.com/plugins.json#greet`                                                                                                                                                             |
| a product's own | whatever a source kind the product registered gets                                              | `<kind>:<value>`                                                                                                                                                                                           |

A product does not write an installer of its own. It passes the directory its
plugins live in; the framework does the rest, the same way for every source:

1. the source kind brings the plugin's files into a staging directory next to
   the plugins;
2. the files are checked — an `index.ts` or `index.js` where the loader looks;
3. the access report is made and the gate asks, unless the risk is low, the
   plugin is local, or consent was given;
4. the staging directory is renamed into place, and the plugins directory
   gets the links plugins import the framework and `zod` through; a failed
   install leaves nothing behind;
5. where the plugin came from and which exact version it is — a commit, a
   version, a digest — is written to the manifest, so updates and removals
   need nothing else.

## The plugins directory

The installer needs a directory; the framework has none of its own.

```typescript
import { PluginInstaller } from '@dyyz1993/xcli-core';

const installer = new PluginInstaller({
  pluginsDir: '/home/ada/.acme/plugins',
  productName: 'acme',
});
```

Each plugin is one directory in it, named after its package without the
scope — `@acme/greet` is installed as `greet` — unless the source or the
install names it otherwise. With `requireMetadata: true` the installer refuses
two plugins: one with no `package.json` at all, and one whose `package.json`
has no metadata field. The field read is the product's `metadataField`, or
`xcli` when it names none. Only the key's presence is looked at: an empty
metadata object passes. Next to the plugins is the manifest,
`.installed-plugins.json`, with one entry per plugin: its source, the commit
or version or digest it is at, and when it was installed.

After installing, the plugin is where the loader looks:

```typescript
const plugin = await installer.install('github:acme/greet');
await core.loader.loadPlugin(plugin.path);
```

An installed plugin can import the framework by name and use `zod` from
wherever it was installed: the install puts `node_modules/<package>` links in
the plugins directory, to the framework and to the packages it runs with.
[What a plugin can import](./plugin-system.md#what-a-plugin-can-import) has
the details.

## Installing

```typescript
// a shorthand string …
await installer.install('github:acme/greet');
await installer.install('@acme/greet@^1');
await installer.install('./greet');

// … or the same source as data
await installer.install({ type: 'git', url: 'https://github.com/acme/greet', ref: 'v1.2.0' });
await installer.install({ type: 'npm', spec: '@acme/greet', registry: 'https://npm.example.com' });
await installer.install({ type: 'local', dir: '/home/ada/plugins/greet', name: 'greet' });
```

`parsePluginSource` turns a shorthand into the same data, for a CLI that wants
to show what a string means before acting on it; `describePluginSource` renders
one line for a prompt or a log. `{ name }` calls the plugin something other
than its package's name — what a CLI's `--name` is for:

```typescript
await installer.install('github:acme/greet', { name: 'welcome' });
```

A plugin that is already installed is not replaced: `install` throws
`PluginAlreadyInstalledError`. Pass `{ force: true }` to replace it, or use
`update`.

### What a name in a shorthand means

A bare name is an npm package, even when a directory of that name exists next
to the current one: `greet` installs the package, `./greet` the directory.

A `local:` source copies the directory as it is, without its `.git`. A `git`
source takes a remote only — `file://` and plain paths are not remotes — and
fetches one commit, shallow, narrowed to the subdirectory when there is one.

An `https://` address on a known git host is read by its ending: one that ends
in `.tgz`, `.tar.gz` or `.tar` is an archive — a repository's own or a file
attached to a release — and anything else there is the repository. A single
file on such a host takes `url:` in front of it, because without it the
address is a web page, not the file.

### One repository, several plugins

A repository that holds several plugins has none at its root. Name the one you
want by its directory, or install them all:

```typescript
// which plugins does it hold?
const { candidates } = await installer.inspect('github:acme/plugins');
// [{ name: 'greet', subdir: 'packages/greet' }, …]

await installer.install('github:acme/plugins/packages/greet');
await installer.install({
  type: 'git',
  url: 'https://github.com/acme/plugins',
  subdir: 'packages/greet',
});

// all of them, each through the gate on its own; the repository is fetched once
await installer.installAll('github:acme/plugins');
```

`install` on such a repository without naming one throws `PluginInvalidError`
with the list. A source that holds exactly one plugin below its root installs
that one.

`installAll` stops at the first plugin it cannot install — one that is
installed already, or one the gate refuses — and throws that plugin's error;
the plugins before it are installed. To bring a repository's plugins up to
date whatever is there, install it again with `{ force: true }`.

A plugin has to arrive built: the installer looks for `index.ts` or
`index.js` and runs no build scripts.

A directory that was not named — the ones `inspect` and `installAll` look
for below the root — counts as a plugin only when it has that entry file
**and a `package.json` of its own**. A package's `lib` or `src` directory
does not, so a package that is no plugin is not taken for one. A directory
you name with `subdir` is the plugin as far as the installer is concerned:
it needs the entry file only, and a missing `package.json` is a warning.

## The access gate

A plugin runs in the CLI's process with the user's privileges. Before anything
is installed, the installer makes the access report — a static reading of the
plugin's sources: the Node capabilities it reaches for, the hosts it talks to,
whether it uses logged-in sessions — and the gate acts on it:

- low risk: installed without a word;
- a local directory: the user's own code; a high risk one is disclosed, never asked;
- medium or high risk from anywhere else: in a terminal the report is printed
  and the person is asked; without a terminal the install fails with
  `PluginAccessConfirmationRequiredError`, and `--yes` is the explicit consent;
- a plugin said to be reviewed: medium risk is disclosed, not asked; high risk
  is never waived. A listing's entry says so with `reviewed: true`. Where no
  listing does — a marketplace the product runs itself — the caller says so
  with `install(source, { reviewed: true })`.

```typescript
import { formatAccessReport, PluginAccessConfirmationRequiredError } from '@dyyz1993/xcli-core';

const streams = { input: process.stdin, output: process.stderr };
try {
  await installer.install('github:acme/greet', { io: streams });
} catch (error) {
  if (error instanceof PluginAccessConfirmationRequiredError) {
    // nobody could answer; the report is in error.report
  }
}

// the caller read the report and accepts it
await installer.install('github:acme/greet', { yes: true });

// the product knows this one was reviewed; no listing says so
await installer.install({ type: 'marketplace', value: 'tools' }, { reviewed: true });

// only look
// `uninstalledDependencies` is what the plugin declares and nothing installed
const { report, uninstalledDependencies } = await installer.inspect('github:acme/greet');
process.stdout.write(formatAccessReport(report!) + '\n');
```

An update is new code: it goes through the gate again, and a listing's review
does not carry over.

## A static index

An index is a JSON file that lists plugins and where to get them. There is one
format: an object with `version`, `updated` and `plugins` — or, tolerated, a
bare array, which is the same format without the first two. A product hosts
one, or leaves it to its users; the framework ships none and has no default
address.

```json
{
  "version": 1,
  "updated": "2026-12-05T08:00:00Z",
  "plugins": [
    {
      "name": "greet",
      "version": "1.2.0",
      "description": "Greets people",
      "repo": "https://github.com/acme/plugins",
      "path": "packages/greet",
      "ref": "v1.2.0",
      "commit": "3f6a1c9e2b7d4058a1c6e9f0b2d4357a8c9e0f12",
      "permissions": ["network"],
      "reviewed": true
    },
    {
      "name": "old-greet",
      "version": "0.9.0",
      "repo": "https://github.com/acme/plugins",
      "path": "packages/greet-0",
      "ref": "v0.9.0",
      "deprecated": { "message": "Renamed", "replacedBy": "greet" }
    }
  ]
}
```

**There is one format, and every index is held to it.** An index is checked in
full and refused as a whole when it breaks one rule: a bad entry may be the one
that was tampered with, and an index that could choose how strictly it is read
would only have to leave its `version` out. The error says which entry and
which field. The object form needs `version` to be `1` and `updated` an ISO
8601 time. Every entry:

- `name`, `version`, `repo`, `path` and `ref`;
- names unique, and one repository directory for one name — however the
  repository is spelled: `https://host/owner/repo`, its `.git` form,
  `git@host:owner/repo` and `ssh://git@host/owner/repo` are one;
- `name` lower case letters, digits and `-`, at most 64 characters;
- `repo` one of those ways of writing a repository: `https://`, `ssh://` or
  `git@host:path` — never `file://`, a local path or `owner/repo`;
- `path` relative to the repository's root (`"."` for the root): `/` between
  folders, no `\`, no control character, no `.` or `..` in it;
- `ref` a tag, a branch or a commit, not starting with `-`, at most 200
  characters;
- `commit`, when given, a full commit id;
- `permissions` a list of the access report's vocabulary, each once;
- `reviewed`, when given, `true` or `false`;
- `homepage` and `site`, when given, `http://` or `https://` addresses;
- a deprecated entry's `replacedBy` naming another entry of the index.

Then the listing is taken at its word once the files are there: the
`package.json`'s version has to be the entry's `version`, and HEAD its
`commit`; `path` has to be the directory that holds the `package.json`. If any
of that is not so, nothing lands. When the entry names no `commit`, the one
that was fetched is what the manifest records. A deprecated entry is installed,
and says so first. The manifest records the index it came from.

An entry's `permissions` are what the access report holds the code against;
`reviewed` is a maintainer's word that the gate honours for medium risk. The
caller may say that word itself, with `install(source, { reviewed: true })`;
given, it outranks the entry. The fields the framework does not read are kept
as they were, on `entry.extra`, for the product's own — a site, a version
floor, dependencies. What only the product can judge is not judged here: that
the name is not one of its built-in plugins', that it matches the plugin's own
metadata, a minimum product version.

```typescript
import { formatPluginIndex } from '@dyyz1993/xcli-core';

const { updated, plugins } = await installer.readIndex('https://example.com/plugins.json');
process.stdout.write(`Updated ${updated}\n${formatPluginIndex(plugins)}\n`);

await installer.install({
  type: 'index',
  index: 'https://example.com/plugins.json',
  name: 'greet',
});
await installer.install('index:https://example.com/plugins.json#greet');
```

## A source kind of your own

A product can teach the installer a new way of getting files — its own
service, a private protocol, an object store — and gets the five steps above
for it like for any built-in source. A kind only brings the files into the
staging directory; it does not verify, gate, place or record.

```typescript
import { join } from 'node:path';
import {
  downloadToFile,
  extractTarGz,
  flattenPackageRoot,
  PluginInstaller,
} from '@dyyz1993/xcli-core';

interface VaultSource {
  type: 'vault';
  value: string; // "team/plugin@version"
}

const installer = new PluginInstaller({ pluginsDir, productName: 'acme' });

// The handler declares the kind's shape itself; the context is typed for it.
installer.sources.register('vault', async (source: VaultSource, { stagingDir, workDir, fetch }) => {
  const [team, slug] = source.value.split('/');
  const tarball = join(workDir, 'plugin.tgz'); // scratch space; removed afterwards
  await downloadToFile(`https://vault.example.com/${team}/${slug}.tgz`, tarball, { fetch });
  extractTarGz(tarball, stagingDir);
  flattenPackageRoot(stagingDir);
  return { resolved: { vault: source.value } }; // what "this exact plugin" means here
});

await installer.install('vault:acme/greet@1.2.0');
await installer.install({ type: 'vault', value: 'acme/greet@1.2.0' });
```

The plugin is called what its package says, as for the built-ins. Files that
carry no package name take the source's `name`, or the `name` the handler
returns.

`downloadToFile` is exported for this use: `https` only (or `http://` to
localhost), streamed with a size limit and a timeout. The same handler can be
given to the constructor as `sources: { vault }` — then it is a named function
whose context parameter is typed `AcquireContext`. The context a kind is
given has everything the built-ins use: the empty `stagingDir`, a scratch
`workDir`, the installer's `fetch`, `run` (a program with an argument array,
never a shell), `timeoutMs`, the streams and the `git` / `npm` programs.
Whatever a kind throws, the installer discards the staging directory.
Registering under a built-in's name replaces it — to route `npm` through a
proxy of your own, for instance.

## A plugin's dependencies

Off by default, the installer installs nothing a plugin declares under
`dependencies`: what is declared is reported (above), and a plugin that
imports one of them fails to load. A product that wants them installed says
so:

```typescript
// For every install, update and installAll of this installer
const installer = new PluginInstaller({
  pluginsDir,
  installDependencies: true,
  registry: 'https://registry.npmjs.org', // where npm installs them from; optional
});

// Or for one call only: the call's word outranks the installer's
await installer.install(source, { installDependencies: true });
await installer.update('greet', { installDependencies: true });
```

What the switch does, when a plugin declares something:

- **Only `dependencies`.** `devDependencies`, `peerDependencies` and
  `optionalDependencies` are never installed.
- **Only what the host does not provide.** A package among the framework and
  the packages it runs with (`zod` included) is never installed a second
  time: the plugin imports the copy this process runs.
- **After the access gate.** A plugin the gate refuses never reaches npm.
- **By npm, with lifecycle scripts disabled** (`--ignore-scripts`): no
  `preinstall`, `install` or `postinstall` script of any installed package
  runs, at any depth. Transitive dependencies come as npm resolves them,
  their optional packages included.
- **Into the plugin's own `node_modules`, as plain files.** A dependency npm
  would install as a link (a `file:` directory, a `link:` spec) is refused:
  the install fails with `PluginDependenciesFailedError`. A failure of any
  kind installs nothing — the plugin does not land, as with every other
  failure.
- **Never over what the plugin brought.** A plugin whose directory already
  has a `node_modules` is left alone: it brought what it has, and npm is not
  run for it.
- **At the versions the plugin locked.** When the plugin ships a
  `package-lock.json` or an `npm-shrinkwrap.json`, npm honours it as it would
  on `npm install`: a locked version is installed as long as it still
  satisfies the range in `dependencies`; one that no longer does is resolved
  again. The plugin's own lock file is never modified. Without one, the
  declared ranges resolve at install time — what npm's registry says on the
  day. None of
  npm's own lock files are kept inside the plugin: they describe the scratch
  manifest, in a directory that does not exist once the plugin has landed.
  `installedDependencies`, on the plugin and in the manifest, is the record
  of what was installed.
- The plugin's own `package.json` is never modified: npm is given a scratch
  manifest with exactly the wanted packages. One line says what is coming in
  before npm runs — `Installing <n> dependencies of "<plugin>": … — their
  code runs with the plugin; the access report does not read them.` — and a
  progress event of the new phase `dependencies` is emitted, between `gate`
  and `place`.

The registry is the installer's `registry`, or — when the plugin came from
an `npm` source that names one — that one. Without either, npm uses whatever
the user's npm configuration says, and runs in the user's working directory
so that their `.npmrc` applies. It is checked as an `npm` source's registry
is: empty, or starting with `-`, is refused.

What was installed is recorded on the plugin and in the manifest, with the
exact version npm put there:

```typescript
const plugin = await installer.install(source);
plugin.installedDependencies; // [{ name: 'left-pad', spec: '^1.3.0', version: '1.3.0' }]
// left out (undefined) when nothing was installed
```

An `update` installs the dependencies again, and the record follows.

**What this means for safety.** The code of those packages runs with the
plugin, with everything the plugin can do, as soon as the plugin imports it.
The access report reads the plugin's own files, not those packages: a report
that says `low` says nothing about them. That is why the switch is off by
default, and why it belongs to a product that has decided to trust the
plugins it installs with it — not to a default.

## Updating, removing, listing

```typescript
const result = await installer.update('greet'); // the recorded source, fetched again
if (result.changed) {
  // another commit, version or digest than before
}

await installer.uninstall('greet');
const installed = await installer.list();
const one = await installer.get('greet');
if (await installer.isInstalled('greet')) {
  /* … */
}
```

For a `git` plugin, `update` fetches the recorded branch, tag or commit again;
one installed at a commit stays at that commit.

## Errors

Every error the installer throws has a `code`, so a CLI can tell them apart
without matching on message text:

| Class                                   | `code`                                | When                                                                                   |
| --------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------- |
| `PluginSourceError`                     | `PLUGIN_SOURCE_INVALID`               | a source that makes no sense, or no such source kind                                   |
| `PluginNotFoundError`                   | `PLUGIN_NOT_FOUND`                    | nothing answers: no such package, repository, ref, directory, URL, index entry         |
| `PluginInvalidError`                    | `PLUGIN_INVALID`                      | the files arrived but are not a plugin, or the source holds several and none was named |
| `PluginIntegrityError`                  | `PLUGIN_INTEGRITY_MISMATCH`           | a download is not what its digest says                                                 |
| `PluginAcquireError`                    | `PLUGIN_ACQUIRE_FAILED`               | git, npm or the network failed; the cause is on `error.cause`                          |
| `PluginAlreadyInstalledError`           | `PLUGIN_ALREADY_INSTALLED`            | a plugin of that name is installed and `force` was not set                             |
| `PluginNotInstalledError`               | `PLUGIN_NOT_INSTALLED`                | nothing to update or remove under that name                                            |
| `PluginAccessConfirmationRequiredError` | `PLUGIN_ACCESS_CONFIRMATION_REQUIRED` | the gate needs an answer nobody can give here; the report is on `error.report`         |
| `PluginAccessDeclinedError`             | `PLUGIN_ACCESS_DECLINED`              | the report was shown and the person said no                                            |
| `PluginDependenciesFailedError`         | `PLUGIN_DEPENDENCIES_FAILED`          | a plugin's dependencies could not be installed (`installDependencies`); the cause is on `error.cause` |

## What the installer does not do

- It runs no build scripts: a plugin that has to be built must arrive built.
- It downloads no dependencies — unless it is asked to. What a plugin may
  need from the framework — the framework itself and the packages it runs
  with, `zod` among them — is reachable from the plugins directory as links
  to the copies this process runs. Anything else a plugin imports is its own
  to bring, the product's to provide, or installed by the installer when it
  is given `installDependencies: true` ("A plugin's dependencies" below).
  What that means for a plugin is said where it can be seen, and nothing is
  downloaded either way:

  - The access report (`inspect`, and the gate) lists under `Dependencies:`
    what the plugin's `package.json` declares — declared, not read: the report
    looks at the plugin's own files, not at those packages.
  - `install` warns, after the gate, when a declared package is neither one
    the host provides nor carried by the plugin under its own `node_modules`:
    one line on the output stream, kept in `InstalledPlugin.warnings` and so
    in the manifest. A plugin that is declined gets no warning, like every
    other cost.
  - `inspect` returns the same list as `uninstalledDependencies` for a source
    that is one plugin (left out for a source that holds several).
  - `loadPlugin` fails with `Cannot find package '…'` when the plugin imports
    one of them anyway; the error then adds that the package is declared in
    the plugin's `dependencies` and nothing installed it, and names
    `installDependencies: true` as the way to have it installed.
    `scanAndLoad` shows that message in its `failed` list.

  `readPluginDependencies`, `uninstalledDependencies` and `providedPackageNames`
  are exported for a product that wants to act on the list — by installing
  the packages itself before the first load, for instance. Only `dependencies`
  is read: `devDependencies`, `peerDependencies` and `optionalDependencies`
  are not packages a plugin counts on finding.
- It does not load plugins. `install` puts files in place; loading is the
  loader's (`loadPlugin(path)` / `scanAndLoad(dirs)`), after the gate has
  let the plugin through.
