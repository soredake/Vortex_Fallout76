# AGENTS.md

## Repository purpose

Vortex game extension for Fallout 76: registers the game, installs mods (BA2 archives,
DLL proxies, wrapper folders) and keeps the game's INI settings in step with the active
profile. CommonJS JavaScript that runs inside Vortex's Electron/Node.js runtime.

## Runtime environment

- CommonJS only (`require` / `module.exports`). ESM-only source must be bundled to
  CommonJS first; esbuild is a dev dependency.
- Node, Electron and Vortex extension APIs only. Browser-only JavaScript cannot touch the
  filesystem or spawn a process.
- Windows first: `path.join`, `path.extname`, `path.basename`; never hard-code separators.
- No TypeScript compiler, no runtime dependencies. Plain JavaScript unless a task
  explicitly introduces a build.
- Stay compatible with the runtime Vortex bundles: the Node floor in `engines` is for the
  tests and CI, not a promise that Vortex ships that version.
- `npm test` and `npm run package` must keep working with no `npm install`: CI runs both
  on a clean checkout, and the shipped zip carries no `node_modules`.

## Key Vortex APIs used here

- `vortex-api`: game registration, installers, mod types, settings, state selectors,
  notifications, logging, file helpers.
- `react` / `react-redux`: settings UI.
- `winapi-bindings`: game discovery and registry access.
- `semver`: migration version gates.
- `vortex-parse-ini`: INI reading and writing.

Use the imports already established in `index.js`; check Vortex's types or sources rather
than inventing a signature (upstream links: [docs/links.md](docs/links.md)).

## Project layout

- `index.js`: wiring only — game, installer, mod type, migrations, settings panel and
  event handlers.
- `lib/game.js`: shared constants (game ids, INI paths, standard Data folders, settings
  keys, `MOD_TYPE_ROOT`).
- `lib/installer.js`: install destinations (Data/ prefix, wrapper stripping, archives
  moved out of subfolders of `Data/`), the `ba2archives` and `rootDlls` attributes, the
  DLL conflict refusal, and keeping the user's `.ini` files and `UniMapConfig.xml` on
  update or reinstall.
- `lib/root-mod.js`: recognises mods that ship a root DLL and finds the DLLs an install
  would overwrite.
- `lib/ba2.js`: reads a mod's `.ba2` through the vendored reader and classifies a
  failure as damage or as a limitation of the reader (see the rule below).
- `lib/hudmodloader.js`: maintains `Data/hudmodloader.ini` from the `hudwidgets`
  attribute the installer records, which holds the `interface/*.swf` file names a
  mod ships loose or inside its archives; it also remembers the names of uninstalled
  mods and drops the lines of disabled ones.
- `lib/unimap.js`: maintains `Data/UniMapConfig.xml` from the `unimapbooks`
  attribute the installer records, which holds the `UniMap_MapBooks/*.xml` files a
  mod ships and their page counts; it also remembers the books of uninstalled mods
  and drops the entries of disabled ones.
- `lib/ini-rescue.js`: rescues a replaced mod's `.ini` files and `UniMapConfig.xml`
  before Vortex undeploys it.
- `lib/custom-ini.js`: owns the platform's custom INI (Steam/Bethesda.net:
  `Fallout76Custom.ini`; Xbox/Game Pass: `Project76Custom.ini`), including creation,
  `sResourceArchive2List`, serialized writes and one-time `.bak`.
- `lib/mod-order.js`: reads `mod-order.txt` and moves its archives to the end of the list.
- `lib/discovery.js`: game discovery and executable choice (Steam, Xbox, Bethesda.net).
- `lib/settings.js`: settings reducer and the Mods-page toggles.
- `lib/migration.js`: the 2.0.0 `ba2archives` backfill, the 2.5.0 DLL mod-type
  repair and the 2.6.0 HUD widget and UniMap map book backfills.
- `third_party/ba2-toolkit`: vendored GPL-3.0 source; `VENDORED.md` has provenance and the
  update steps.
- `scripts/build-vendor.js`: esbuild build of the bundled CommonJS reader.
- `scripts/package.js`: builds `dist/Vortex_Fallout76-<version>.zip`.
- `info.json`, `CHANGELOG.md` (user-facing notes the release workflow publishes),
  `README.md` (user-facing features, settings, troubleshooting).
- `test/`: one suite per module, plus `helpers/vortex-stub.js` (Vortex-only modules) and
  `helpers/context.js` (recording extension context for the wiring tests).
- `assets/`: game and tool images.
- `docs/`: repository documentation only. Not shipped; `FILES` in `scripts/package.js`
  decides what ships.

Behaviour belongs in a `lib/` module so tests can require it directly — there are no
test-only exports. Tests reach Vortex-only modules through `test/helpers/vortex-stub.js`,
never by stubbing them per file.

## Development rules

- Follow CommonJS conventions and the existing module style. Keep functions focused and
  pure where practical, so installer transformations stay testable outside Vortex.
- Use `async`/`await` for new asynchronous code, but preserve existing Bluebird/Vortex
  conventions where they are already in use.
- Treat Vortex state as incomplete: uninstalled mods leave stale profile entries, and
  missing records, attributes and folders must not crash. Read nested state with
  `util.getSafe`.
- `profile-did-change` carries only the new profile id: it can be `undefined`, fires at
  startup and fires for other games' profiles. Resolve it and filter by `gameId`, the way
  `index.js` does.
- Preserve unknown and hand-written INI entries unless a setting or behaviour explicitly
  requires removing them, and preserve formatting: line endings, BOMs, and no rewrite
  when nothing changed.
- Archive order comes from `mod-order.txt`, never from a list in code.
- Match game and archive paths case-insensitively and separator-normalized.
- Avoid broad wrapper-folder stripping; check `test/install-paths.test.js` before
  changing destination behaviour.
- Dispatch actions instead of mutating shared Vortex state.
- Keep notifications user-facing and actionable, with stable ids.
- Touch the platform's Fallout 76 custom INI only inside `lib/custom-ini.js`, and never
  let the parser create the file it writes. Select the INI from the discovered executable:
  Steam/Bethesda.net uses `Fallout76Custom.ini`; Xbox/Game Pass uses `Project76Custom.ini`.
  (why: [invariants](docs/invariants.md#platform-custom-ini))
- A deployed mod's `.ini` files and `UniMapConfig.xml` belong to the user: rescue them
  on `will-remove-mods` with an `onAsync` handler, write them over the extracted copies,
  resolve the deployed path from the mod's type, drop kept copies only on
  `did-install-mod`, and never reintroduce an attribute listing a mod's config files.
  Only those files are kept; other XML files are mod data. (why:
  [invariants](docs/invariants.md#the-config-rescue-runs-on-will-remove-mods))
- Update vs reinstall: `classifyInstall` compares the replaced mod with its download
  record (Nexus ids under `download.modInfo.nexus.ids`), anything unidentified counts as
  an update, and a reinstall asks with its own dialog while an unattended install takes
  the default. (why: [invariants](docs/invariants.md#update-vs-reinstall))
- A `.dll` at an archive root is a DLL proxy: emit `setmodtype` with `MOD_TYPE_ROOT`,
  keep `.dll` in `MOD_ROOT_EXTENSIONS`, refuse a DLL another mod already has in the game
  folder (`util.UserCanceled` plus a notification naming it), never overwrite, and repair
  legacy installs with `migrateDllMods`. A `.ba2` in such a mod is left out of
  `ba2archives` and reported, because the game only loads archives from `Data/` and that
  mod deploys to the game folder. (why:
  [invariants](docs/invariants.md#dll-mods-deploy-into-the-game-folder))
- A plain mod is checked against Vortex's deployment manifest (`util.getManifest` for
  the default type): a destination another mod already deploys refuses the install
  (`util.UserCanceled` plus an error naming the files and mods), like a root DLL
  conflict, because deployment would replace the other mod's file. (why:
  [invariants](docs/invariants.md#plain-mod-conflicts-are-refused))
- Never `require` anything under `third_party/`: go through `lib/ba2.js`. After changing
  the vendored source or the entry, run `npm run build:vendor`; it derives the input list
  from esbuild's resolve graph, and the bundle is committed and hash-checked, and CI
  rebuilds it to prove the committed bytes match the sources. (why:
  [invariants](docs/invariants.md#the-ba2-reader-is-vendored-and-bundled))
- A structurally damaged `.ba2` (bad magic, tables or a name table past the end)
  refuses the install: `util.UserCanceled` plus an error naming the archive, because the
  game loads nothing from it. A layout the reader does not implement (another BA2
  version, PlayStation textures, unusual chunk layouts, other texture chunk header
  sizes) is one warning per install instead (stable id, mod and file names) and installs
  anyway, because the game may read it fine. An error the classification does not
  recognise is a warning too, never a refusal.
- Register a listener with `onAsync` only for the events Vortex emits through
  `emitAndAwait` (`will-remove-mods`, `did-deploy`). A plain `events.emit` event
  (`did-install-mod`, `gamemode-activated`, `profile-did-change`) goes on `events.on`:
  registered the other way it makes Vortex raise an "Invalid event handler" error every
  time it fires. (why: [invariants](docs/invariants.md#events-are-not-all-awaited))
- Log caught operational errors with Vortex's `log`, and also notify when the user can act
  on the failure (an unreadable or unwritable INI): a log-only failure looks identical to
  a broken mod.
- Anything loaded at runtime must be listed in `FILES` in `scripts/package.js`. That is
  the only copy of the list; local and release builds both use it.
- The zip is written by `scripts/zip.js`; keep the writer dependency-free and
  deterministic.

## Fallout 76 specifics

- The game ID is `fallout76`.
- Steam app ID: `1151340`.
- Xbox package ID: `BethesdaSoftworks.Fallout76-PC`.
- The default mod-data folder is `Data`.
- Fallout 76 archive files use `.ba2`.
- HUDModLoader widget names come from the mod's own `interface/*.swf` files, loose
  in the mod archive or inside one of its `.ba2` archives, never from a table of mod
  names in code. A line is the file name without `.swf`: HUDModLoader appends the
  extension itself, and the shipped ini uses the same bare names. A hand-written or
  older line with `.swf` is the same widget and must not be added twice. The
  installer records the names as `hudwidgets`; `migrateHudWidgets` backfills mods
  installed before 2.6.0; and the loader's own framework SWFs are not widgets.
- UniMap map books are listed in `Data/UniMapConfig.xml`, which is XML and not an INI:
  the books live in the `<MapBooks>` element, and each one is a `<MapBook>` element
  with its page count in the `<MapPages>` element that follows it. A book is an
  `.xml` file in `UniMap_MapBooks/`, shipped loose in the mod archive, and its page
  count is the highest `<Map Page="N">` number in it. The installer records the books
  as `unimapbooks`; `migrateUnimapBooks` backfills mods installed before 2.6.0.
  `<MapBooksPitt>` (The Pitt) is a list of its own and is left alone.
- Standard Data subfolders include `interface`, `meshes`, `music`, `scripts`, `sound`,
  `strings`, `textures`, `materials`, `programs`, `video`, and `vis`; their internal
  structure must be retained.
- The platform's custom INI is maintained under `My Games/Fallout 76` in the Vortex
  documents path: Steam/Bethesda.net uses `Fallout76Custom.ini`; Xbox/Game Pass uses
  `Project76Custom.ini`.
- Game executable detection must support Steam (`Fallout76.exe`) and Xbox
  (`Project76_GamePass.exe`).

## Testing

Run `npm test` from the repository root with Node 20+ (the floor in `package.json`;
CI also runs Node 22). It is the bare `node --test`: let the runner discover the files and
do not pass a directory or glob, because Windows shells do not expand globs. Tests stub
Vortex-only modules so installer behaviour runs in plain Node.js; do not add Vortex
runtime dependencies to test setup when a stub or a pure function is enough.

CI also runs a `package` job: `npm run package`, then checks the archive name against
`info.json`, its integrity, that every `lib/*.js` module and an `assets/` file are inside,
and that no `test/`, `scripts/` or `dist/` entry shipped.

`npm install` points git at the committed `.githooks` (`scripts/install-hooks.js`), so a
commit rebuilds the vendored bundle first, then runs the tests and refuses an unstaged
bundle. That is a local convenience; CI runs the same gates on a fresh checkout.

Before finishing a change:

1. `npm test`.
2. `git diff --check`.
3. Review the diff: only the intended files changed.
4. The manual matrix, when Vortex behaviour, state shape, deployment or
   Electron/Windows integration may be involved (see below).

## Verifying in Vortex

No test can start Vortex. **After touching installer, INI, migration or event code, read
[docs/verifying-in-vortex.md](docs/verifying-in-vortex.md) and run its matrix** on a
scratch profile, then say what you could not verify.

## Change checklist

- Preserve game discovery for both Steam and Xbox.
- Preserve the platform custom INI's archive filtering semantics for both Steam and
  Xbox/Game Pass.
- Add or update tests for installer layout changes.
- Update `README.md` or metadata only when user-visible behaviour or the version changes.

## Commits and generated files

- Do not commit secrets, Vortex state, game installations, or temporary test files.
- Do not commit `dist/` (local packages from `npm run package`) or `node_modules/`; both
  are git-ignored.
- Keep comments accurate and concise; remove comments that duplicate obvious code.
- If a change alters behaviour documented in a test, update the test rather than weakening
  its assertions.

## Releases

- A version is released when its `v<x.y.z>` tag exists in this repository; `release.yml`
  turns that tag into a GitHub release. Until then its changelog entries stay under
  `## [Unreleased]`, without a `## [x.y.z] - date` heading. The heading is what the release
  workflow publishes verbatim, so writing it early puts a release date on notes that never
  shipped, and the next release has to reconcile a section that was never published.
- The release commit does the whole move at once: turn `Unreleased` into the dated heading
  for that version, bump `info.json`, and push the tag `release.yml` checks against it.
  `npm run release` does it from a clean tree: it runs the same gates as CI (tests and the
  vendored bundle rebuild), commits the changelog move, tags, pushes and waits for the
  release run. `npm run release -- --dry-run` prints the plan without touching anything.
- `info.json` can legitimately move earlier: `test/metadata.test.js` fails when the
  declared version is below a migration's gate (`DLL_MOD_VERSION`), so adding a migration
  forces the bump before the release. A higher declared version is harmless; a dated
  changelog heading is not.
- Finding a dated section with no tag: fold it back under `Unreleased`, keeping the entries
  and dropping the date.
