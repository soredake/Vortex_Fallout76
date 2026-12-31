# Changelog

Changes that matter to people using this extension, newest first. Versions match
`info.json` and the git tag; the release workflow publishes the section for the
released version verbatim, so entries are written for users rather than as a
dump of commit subjects.

## [2.8.0] - 2026-12-31

### Changed

- `mod-order.txt` includes the recommended Pip-Boy archive order and CampSwapLock
  before BuffsMeter. Existing files receive missing entries once, preserving their
  existing lines and order.

### Added

- The archive list is now automatically shortened when it exceeds 255 characters.
  The game stops reading `sResourceArchive2List` after 255 characters, so archives
  listed past that point never loaded; with enough mods installed this silently
  broke mods that need `HUDModLoader.ba2` or `ChatMod.ba2`. When the list is too
  long, Vortex now hardlinks each archive to a very short name (`0.ba2`, `1.ba2`…) in the
  same `Data` folder and writes the short names to the INI, so every archive stays
  loaded. Original files are untouched, the mapping is kept in
  `Data/vortex_archive_links.json`, and links are removed again when their archive
  leaves the list. If an existing mod archive already uses a short name, or if a
  candidate name is already taken by a real file on disk, it is preserved and
  never overwritten. A new setting, "Shorten sResourceArchive2List when it is too
  long", controls it and is on by default; a warning names the problem when even
  short names are not enough or when shortening is turned off.

## [2.7.0] - 2026-12-12

### Added

- HUDModLoader is now listed in Text Chat's `Data/configuration/chatmod.ini`
  (`[hudModListSettings]` `hudModList`) while both mods are enabled, which is what
  makes Text Chat load it. The value is appended to an existing list and never
  duplicated, and it is removed again when HUDModLoader is disabled or uninstalled.
  Text Chat writes that file only on its first launch and Vortex runs nothing while
  the game is open, so a missing file is created with just that setting. The rest of
  an existing file, including line endings and a BOM, is left untouched.

### Changed

- `npm run release` now fast-forwards the branch to origin after publishing, so the
  next change starts from what shipped.

### Fixed

- Text Chat's own SWFs are no longer written into `Data/hudmodloader.ini`. They
  carry the HUDTools classes the game's HUD is built from, so they looked like
  widgets, but Text Chat is the mod that hands the HUD to HUDModLoader and cannot
  also load through it. A line an earlier version already wrote is taken out the
  next time the list is updated.
- Installing Text Chat over HUDModLoader (or the other way round) is no longer
  refused over `interface/hudmenu.swf`. Both ship that file on purpose: Text Chat's
  replacement menu is what loads HUDModLoader, so either copy works. Any other mod
  that ships `interface/hudmenu.swf` next to one of them is still refused.

## [2.6.4] - 2026-12-11

### Changed

- A release no longer tries to create the pinned Nexus post through the API,
  which cannot reach a mod's Posts tab: the release job writes the ready BBCode
  post to its summary so it can be pasted and pinned on the mod page.
- The release now keeps the Nexus mod page description in sync with
  `docs/nexus-description.md`, so the page states what the current version does.

## [2.6.3] - 2026-12-11

### Fixed

- The release upload to Nexus Mods now succeeds: the archive PUT carries the
  `Content-Type` (`application/octet-stream`) the presigned URL is signed for,
  so storage accepts the file instead of rejecting it with a signature mismatch.

## [2.6.2] - 2026-12-10

### Fixed

- Publishing a release to Nexus Mods no longer fails during the archive upload:
  the upload request now sends the signed `Content-Type` header that the
  presigned upload URL requires.

## [2.6.1] - 2026-12-10

### Fixed

- Vault keeps its managed files honest after a whole-codebase audit: the HUD and
  UniMap INI writes are serialized per file and go through a temporary file and
  rename, kept-file rescues remember one slot per installed mod, and paths that
  would leave the game folder are refused.
- A mod that ships two archives with one name is refused at install time instead
  of silently overwriting one of them, and archive list entries are compared
  without case, so a duplicate is kept once.
- UniMap's `mapmenu.swf` is no longer treated as a HUDModLoader widget; stale
  `mapmenu` lines left by an earlier scan are removed from `hudmodloader.ini`.
- HUDModLoader widgets are now recognized by the HUDTools classes inside their
  `.swf` (loose or inside a `.ba2`), so the game's own interface SWFs, which share
  the prerequisite classes, are no longer mistaken for widgets.
- HUDModLoader builds that only need the loader's HUDMenu host, such as Auto
  Casual Team's HUDModLoader download, are recognized by their
  `requires-HUDMenu-host!` assertion and added to `hudmodloader.ini` even though
  they do not embed the HUDTools classes.
- SWFs compressed with LZMA (`ZWS`) are read as well as zlib (`CWS`) and
  uncompressed (`FWS`) files, so a ZWS HUD widget is still recognized.
- `README` and `INSTALL` documentation files in a mod archive are no longer
  deployed into the game folder.
- Installing a mod whose `.ba2` packs a `.swf` another mod already provides is
  refused, including when the other copy is loose or inside a different archive;
  previously only files the game deploys directly were compared.
- A UniMap map book whose file name contains `Pitt` is now listed in
  `<MapBooksPitt>` instead of `<MapBooks>`, so The Pitt maps appear on the map they
  were made for. A book put in the wrong list by an earlier version is moved, and its
  existing entry in `<MapBooksPitt>` keeps its book number. A file without
  `<MapBooksPitt>` is left as it is and reported in the log.
- A UniMap map book whose mod update changed its page count now gets the new count
  in `UniMapConfig.xml`; the entry used to keep the old one.
- A conflict refusal names the owning mod in the log for every file, and an install
  logs the archive members it shares with another mod's archive, so a mod that appears
  to do nothing can be traced.

### Added

- Xbox/Game Pass installs use `Project76Custom.ini`, selected from the discovered
  `Project76_GamePass.exe`; Steam and Bethesda.net installs continue to use
  `Fallout76Custom.ini`.
- A release now needs a recorded manual check in Vortex. `npm run record:vortex`
  writes `docs/vortex-check.md` after the matrix passes, and the release script
  refuses a version whose `lib/` or `index.js` changed after that commit. No test can
  start Vortex, so this is the only gate that covers what the extension writes into a
  real one.

### Changed

- The name tables of deployed `.ba2` files are kept between installs and read again
  only when an archive changes, so a large mod list does not slow every install that
  ships an archive.

## [2.6.0] - 2026-12-05

### Added

- HUD mods installed through Vortex are added to `Data/hudmodloader.ini`, the list
  of widgets HUDModLoader loads. A widget is an `interface/*.swf` shipped loose in
  the mod archive or inside one of its `.ba2` files, and its line is the file name
  without the `.swf` extension; HUDModLoader's own framework files are left out.
  An entry is never duplicated, even against a hand-written line that keeps `.swf`.
  Disabling or uninstalling a mod removes its line, and the line stays gone after a
  deployment restores HUDModLoader's copy of the file. Lines that belong to no
  installed mod are never touched. Mods installed by an earlier version are filled
  in once on the first start after updating, from their loose files and archives.
- Installing a plain mod whose file is already deployed by another mod is refused,
  with a message naming the file and the mod that provides it. Deploying it would
  replace the first mod's file; disable that mod and deploy, then install again.
- UniMap map books installed through Vortex are added to `Data/UniMapConfig.xml`.
  A map book is a `UniMap_MapBooks/*.xml` file shipped loose in the mod archive, and
  its entry is the `<MapBook>` element with the file path and the number of pages
  read from the XML's `<Map Page="N">` elements. An entry is never duplicated against
  the shipped sample or a hand-written entry. Disabling or uninstalling a mod removes
  its map books, and they stay removed after a deployment restores UniMap's copy of
  the file. Entries that belong to no installed mod are never touched. Mods installed
  by an earlier version have their map books read from the staged files on the first
  start after updating, so they work without a reinstall.

### Changed

- `UniMapConfig.xml` now survives a mod update, like `.ini` files do. Only that XML
  file is kept; other XML files come from the update.
- Readme files (`readme*`, any case, any folder) are no longer deployed into the game
  folder. They are documentation, not content the game loads.

## [2.5.0] - 2026-12-04

### Fixed

- A mod that keeps its `.ba2` in a subfolder of `Data/` now has the archive installed
  directly in `Data/`, where the game looks for it. Before, it was listed under a path
  the game never resolves, so the mod did nothing in game. The install says where the
  file went, and a mod shipping two archives with one file name is refused, because
  only one of them can exist there.
- A DLL mod that also ships a `.ba2` no longer lists that archive in
  `sResourceArchive2List`. Such a mod is installed into the game folder, and the game
  loads archives only from `Data/`, so the entry would never load; the install says so
  instead.
- Installing a mod no longer ends in an "Invalid event handler" error. The extension
  listened for one of Vortex's events in a way only awaited events allow, so every
  successful install reported an error after it had already finished properly.
- Mods that ship a DLL at their root (XSCAL) and were installed before this version
  are switched to the game-folder mod type on the first start after updating. They
  used to deploy into `Data/`, where the game never loads a DLL from; deploy once
  and the files move out of it.
- Updating a mod that deploys into the game folder itself (XSCAL and other DLL
  mods) no longer loses your edited `xscal.ini`: the `.ini` preservation looked for
  that file under `Data/`, where the mod never put it.
- Upgrading from a pre-2.0.0 install no longer hangs. The migration that records
  each mod's `.ba2` files never finished, so an older install could stall on the
  first start after updating.
- Fallout 76 installed outside Steam and the Xbox app now produces a clear "not
  found" error instead of an internal `ReferenceError` in the Bethesda.net
  fallback.
- A `Fallout76Custom.ini` that cannot be read or written now raises a Vortex
  notification. Before, the only trace was in the log, which looks exactly like
  "mods are installed but nothing loads".
- Two archive-list updates that overlap can no longer save a stale list: INI
  rewrites are queued instead of interleaving.
- An `sResourceArchive2List` key spelled with different capitalization is updated
  in place. It used to gain a duplicate key, leaving the game reading the old list.
- Rewriting `Fallout76Custom.ini` no longer discards the other sections and comments
  in the file, and no longer re-encodes it: the update edits a copy of the original,
  so its BOM and encoding survive.

### Changed

- A structurally damaged `.ba2` now refuses the install with the file named, instead
  of installing a mod the game loads nothing from. Archives this extension's reader
  does not implement — another BA2 version, PlayStation textures, unusual chunk
  layouts, other texture chunk header sizes — still install and only raise a warning,
  because the game may read them fine.
- Extension code lives in `lib/` modules behind `index.js` (game detection,
  installer, archive list, INI handling, settings, migration). Nothing changes in
  Vortex, but releases now ship the `lib` folder next to `index.js`.
- A release artifact is only built when the tests pass, and the release notes come
  from this file instead of being generated from commit subjects.
- The release is packaged by the same `npm run package` used locally, so a build
  made for testing in Vortex and the published download contain the same files.
- Xbox / Game Pass installs are found through their `Content` folder, so mods
  deploy to the `Data` folder the game actually reads.
- A mod whose only top-level file is an `.ini` keeps its folder. It used to be
  flattened into `Data`, which lost the folder the mod expected.
- The archive list is written in a stable order (by archive name), so which mod
  wins a file conflict no longer depends on the order mods were enabled.
- Before the first rewrite the original `Fallout76Custom.ini` is kept as
  `Fallout76Custom.ini.bak`, and updates go through a temporary file, so a crash
  cannot leave a half-written INI.
- Switching to another profile refreshes the archive list even when nothing needs
  deploying.

### Added

- Updating a mod no longer overwrites the `.ini` files it ships: the copies you
  have been editing in the game folder are kept, so your changes survive the
  update. The new **Keep .ini changes when a mod is updated** setting (on by
  default) controls it. The files to keep are read from the mod's own staging
  folder, so mods installed before this version are covered too.
- Reinstalling a mod that ships `.ini` files now asks once, with an
  **Overwrite .ini's** checkbox that is on by default: continuing puts the mod's
  own files back, unticking it keeps your edits for that install only.
- Mods that ship a DLL in their archive root (`dxgi.dll`, the XSCAL family) are now
  installed into the game folder itself instead of `Data/`, where the game could not
  load them.
- Installing a mod that would put a DLL under a name another installed mod already
  uses is refused, with a message naming that mod and what to do: disable it and
  deploy so the file is removed, then install. Before, the second mod silently
  replaced the file and the first one stopped working.
- Each `.ba2` a mod ships is now checked while it is being installed. An archive
  that cannot be read (a renamed BSA, a truncated download, a repack that produced
  a broken file) now raises a warning naming the mod and the file, because the game
  loads nothing from it even though it is listed in `sResourceArchive2List`. One
  notification per install covers every such archive, and the log keeps the detail.
  A broken archive never blocks the install.
- `mod-order.txt`, next to `Fallout76Custom.ini`, lists the archives that have to
  load after all others. It ships with `HUDModLoader.ba2` and `ChatMod.ba2` so
  HUDModLoader stays last and Text Chat still gets the final slot
  ([mod 3144](https://www.nexusmods.com/fallout76/mods/3144)).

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
