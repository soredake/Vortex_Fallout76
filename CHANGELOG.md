# Changelog

Changes that matter to people using this extension, newest first. Versions match
`info.json` and the git tag; the release workflow publishes the section for the
released version verbatim, so entries are written for users rather than as a
dump of commit subjects.

## [Unreleased]

### Fixed

- Upgrading from a pre-2.0.0 install no longer hangs. The migration that records
  each mod's `.ba2` files never finished, so an older install could stall on the
  first start after updating.
- Fallout 76 installed outside Steam and the Xbox app now produces a clear "not
  found" error instead of an internal `ReferenceError` in the Bethesda.net
  fallback.
- A `Fallout76Custom.ini` that cannot be read or written now raises a Vortex
  notification. Before, the only trace was in the log, which looks exactly like
  "mods are installed but nothing loads".

### Changed

- Extension code lives in `lib/` modules behind `index.js` (game detection,
  installer, archive list, INI handling, settings, migration). Nothing changes in
  Vortex, but releases now ship the `lib` folder next to `index.js`.
- A release artifact is only built when the tests pass, and the release notes come
  from this file instead of being generated from commit subjects.

## [2.4.0] - 2026-11-15

### Added

- Settings toggle to keep archives contributed by disabled mods out of
  `sResourceArchive2List` (on by default: disabled mods' archives are removed).
- Install support for archives that wrap their content in a single top-level
  folder, so `ModName/ModName.ba2` no longer ends up in `Data/ModName/`. Functional
  folders such as `XSCAL/Plugins` are kept as-is.
- `sResourceArchive2List` is refreshed after a manual deployment, not only after a
  profile change.

### Fixed

- The settings toggle responds to clicks again.
- Stale `.ba2` entries from disabled or uninstalled mods are removed from
  `Fallout76Custom.ini`.
- `Data/` prefixes are stripped on install, preventing `Data/Data/` nesting.

Earlier versions are listed on the
[releases page](https://github.com/soredake/Vortex_Fallout76/releases).
