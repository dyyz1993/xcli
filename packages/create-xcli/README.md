# create-xcli

Scaffolds a new project on [X CLI](https://github.com/dyyz1993/xcli) (`@dyyz1993/xcli-core`), a
framework for plugin-based command-line programs.

```bash
npm create xcli@latest my-cli
npm create xcli@latest my-api -- --template api
```

The arguments after `--` go to this program; without `--`, npm keeps them for itself.

## Templates

| Name             | What it makes                                      |
| ---------------- | -------------------------------------------------- |
| `base` (default) | An empty command-line program on the framework     |
| `minimal-plugin` | A plugin with one type-safe command                |
| `browser`        | A program that drives a browser through Playwright |
| `database`       | A program with database-backed commands            |
| `api`            | A program that calls an HTTP API                   |

The templates live in the framework, not here: a project scaffolded by version `0.23.x` of the
framework depends on `^0.23.0` of it, whatever this package's own version is.

## Options

| Option                  | Effect                                       |
| ----------------------- | -------------------------------------------- |
| `--template, -t <name>` | Which template to generate (default: `base`) |
| `--force, -f`           | Generate into a directory that is not empty  |
| `--help, -h`            | Usage and the list of templates              |

Nothing is written into a directory that already has something in it unless `--force` is given:
every template replaces each file it names, and a second run into an existing project would
replace its `package.json`, `README.md` and `.gitignore`.

## As a library

```ts
import { createEngine, generateProject } from 'create-xcli';

const result = await generateProject(
  { projectName: 'my-cli', template: 'base', variables: {} },
  '/path/to/parent'
);
```
