# Development reference

This is a lookup for repository structure and Fallout 76 integration facts. Agent
instructions and required workflows live in the root [AGENTS.md](../AGENTS.md); user-facing
features live in the [README](../README.md). The [invariants](invariants.md) explain the
reasoning behind behavior that must not regress.

## Repository purpose

Vortex game extension for Fallout 76: registers the game, installs mods (BA2 archives,
DLL proxies, wrapper folders) and keeps the game's configuration in step with the active
profile.

## Vortex APIs

- `vortex-api`: game registration, installers, mod types, settings, state selectors,
  notifications, logging and file helpers.
- `react` / `react-redux`: settings UI.
- `winapi-bindings`: game discovery and registry access.
- `semver`: migration version gates.
- `vortex-parse-ini`: INI reading and writing.

The upstream links are collected in [docs/links.md](links.md).

## Project layout

- `index.js`: wiring for the game, installer, mod type, migrations, settings panel and
  event handlers.
- `lib/game.js`: shared constants (game ids, INI paths, standard Data folders, settings
  keys, `MOD_TYPE_ROOT`).
- `lib/installer.js`: install destinations (Data/ prefix, wrapper stripping, archives
  moved out of subfolders of `Data/`), mod attributes, conflict checks, and preservation
  of user config files on update or reinstall.
- `lib/root-mod.js`: recognises mods that ship a root DLL and finds the DLLs an install
  would overwrite.
- `lib/ba2.js`: reads a mod's `.ba2` through the vendored reader and classifies a
  failure as damage or as a limitation of the reader.
- `lib/hudmodloader.js`: maintains `Data/hudmodloader.ini` from the `hudwidgets`
  attribute, which records HUD widgets shipped as `interface/*.swf` files loose or
  inside archives; the map-menu replacement `mapmenu.swf` is excluded.
- `lib/chatmod.js`: keeps HUDModLoader in Text Chat's own
  `Data/configuration/chatmod.ini` (`[hudModListSettings]` `hudModList`) while both
  mods are enabled. The file belongs to Text Chat and is edited in place; a missing
  one is created with just that setting, because Text Chat only writes it on its
  first launch and nothing in Vortex runs while the game is open.
- `lib/unimap.js`: maintains `Data/UniMapConfig.xml` from the `unimapbooks` attribute,
  which records UniMap map-book XML files and their page counts.
- `lib/ini-rescue.js`: rescues a replaced mod's `.ini` files and `UniMapConfig.xml`
  before Vortex undeploys it.
- `lib/custom-ini.js`: creates and maintains the platform custom INI, including
  `sResourceArchive2List`, archive-list shortening via hardlinks, serialized
  writes and the one-time `.bak`.
- `lib/mod-order.js`: reads `mod-order.txt` and moves its archives to the end of the list.
- `lib/discovery.js`: game discovery and executable choice (Steam, Xbox, Bethesda.net).
- `lib/settings.js`: settings reducer and the Mods-page toggles.
- `lib/migration.js`: historical attribute and mod-type backfills.
- `third_party/ba2-toolkit`: vendored GPL-3.0 source; `VENDORED.md` has provenance and
  update steps.
- `scripts/build-vendor.js`: builds the bundled CommonJS reader with esbuild.
- `scripts/package.js`: builds `dist/Vortex_Fallout76-<version>.zip`.
- `info.json`, `CHANGELOG.md` and `README.md`: metadata and user-facing release content.
- `test/`: module suites, plus `helpers/vortex-stub.js` for Vortex-only modules and
  `helpers/context.js` for recording extension context in wiring tests.
- `assets/`: game and tool images.
- `docs/`: repository documentation only; `FILES` in `scripts/package.js` controls what
  ships.

## Fallout 76 integration facts

- Game id: `fallout76`.
- Steam app id: `1151340`.
- Xbox package id: `BethesdaSoftworks.Fallout76-PC`.
- Default mod-data folder: `Data`; archive extension: `.ba2`.
- Steam executable: `Fallout76.exe`; Xbox/Game Pass executable:
  `Project76_GamePass.exe`.
- Standard `Data/` subfolders include `interface`, `meshes`, `music`, `scripts`,
  `sound`, `strings`, `textures`, `materials`, `programs`, `video` and `vis`; their
  internal structure must be retained.
- The platform custom INI is maintained under `My Games/Fallout 76` in the Vortex
  documents path. Filename selection and ownership are described in
  [the platform custom INI invariant](invariants.md#platform-custom-ini).
- HUDModLoader widget names come from the mod's own `interface/*.swf` files, loose in
  the mod archive or inside its `.ba2` archives. The reader accepts uncompressed
  (`FWS`), zlib (`CWS`) and LZMA (`ZWS`) SWFs. A file is only a widget when its
  ActionScript embeds the HUDTools classes (`SharedHUDTools` and the Shared API
  dependencies from the HUDTools modder guide) or asserts `requires-HUDMenu-host!`
  because it needs the loader's HUDMenu host (Auto Casual Team's HUDModLoader build
  does this); the game's own interface SWFs have the shared prerequisites but not
  `SharedHUDTools`, so the location alone is not enough.
  The INI line is the bare filename without `.swf`; a hand-written or older line with
  the extension represents the same widget. The loader's framework SWFs and the
  map-menu replacement `mapmenu.swf` are not widgets.
- UniMap map books are loose `.xml` files under `UniMap_MapBooks/`. In
  `Data/UniMapConfig.xml`, books live in `<MapBooks>` as `<MapBook>`/`<MapPages>`
  elements, and the page count is the highest `<Map Page="N">` number in the book.
  The Pitt maps are a list of their own: a book whose file name contains `Pitt` goes
  in `<MapBooksPitt>` as `<MapBookPitt>`/`<MapPagesPitt>`, with the next free number of
  that list. The two lists number their books separately, and a book in the wrong list
  never shows on the map it was made for: a required book in the other list is taken
  out of it, and its entry in the right list is not touched, so its number stays.
  A listed book keeps its entry, and a page count that changed in a mod update is
  written into it. A file without `<MapBooksPitt>` is reported in the log, and its
  Pitt books are left out: the extension does not write an element UniMap did not.
