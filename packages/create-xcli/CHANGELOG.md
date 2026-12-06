# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/), the versions
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2026-12-06

Nothing of this package's own changed. It depends on `^0.23.0` of the framework now, so that the
projects it scaffolds use the core that carries the dependency report and the opt-in
`installDependencies` switch of that version.

## [0.5.0] - 2026-12-06

Nothing of this package's own changed. It depends on `^0.22.0` of the framework now, so that the
projects it scaffolds use the core that carries the loader and installer fixes of that version.

## [0.4.0] - 2026-12-05

This package moved here from its former repository, and the move is the release.

### Fixed

- **It can be installed.** Every version published before this one declared its dependency as
  `workspace:*`, which npm refuses (`EUNSUPPORTEDPROTOCOL`). The dependency is now the range a
  consumer writes: `^0.21.0`.

### Added

- `--force`: generate into a directory that already has something in it. Without it a run into
  such a directory stops before writing anything; before, it replaced every file the template
  names — `package.json`, `README.md`, `.gitignore` — in whatever project was there.
- `--help`: usage and the list of templates.
- "Next steps" at the end of a run name only what the generated package can do. It used to end
  with `npm start` for every template, whether or not the package had a `start` script.
- As a library: `generateProject` refuses a project name that is not a directory name, returns
  the files it replaced, and takes `{ force }`; `parseCliArgs` reports `force` and `help`.

### Changed

- Projects it scaffolds depend on `^0.21.0` of the framework, the version whose templates they
  get. They used to depend on `^0.9.0` (three templates) or `^0.14.0` (one).
