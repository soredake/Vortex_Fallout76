# AGENTS.md

## Repository purpose

This repository is a Vortex game extension for Fallout 76. It registers the game with Vortex, provides an installer for BA2 archives and mod layout, and maintains Fallout 76 INI settings.

The extension is primarily CommonJS JavaScript and runs inside Vortex's Electron/Node.js environment.

## Runtime environment

- The Vortex extension runtime supports CommonJS modules only. Use Node.js APIs and CommonJS (`require(...)` / `module.exports`) in this repository.
- ESM-only source or dependencies must be bundled/transformed to CommonJS before use; use a bundler such as [esbuild](https://esbuild.github.io/) when needed.
- Vortex extension code may use Node.js APIs, Electron APIs exposed by Vortex, and Vortex's extension APIs. CommonJS modules are the established style.
- Do not assume browser-only JavaScript is sufficient for file-system or process operations.
- Prefer APIs that work across Vortex-supported Windows environments. Fallout 76 paths and INI files are Windows-oriented; use `path.join`, `path.extname`, and `path.basename` rather than hard-coding `/` or `\\` separators.
- TypeScript may be used only when consistent with the surrounding project and build setup. This repository has no TypeScript compiler and no dependencies, so plain JavaScript is preferred unless a task explicitly introduces a TypeScript build.
- Preserve compatibility with Vortex's runtime. Do not add modern Node.js or package dependencies unless they are available to Vortex and the extension explicitly declares/supports them.

## Useful information about developing extensions

- [ba2-toolkit](https://github.com/soredake/ba2-toolkit) — used for parsing Bethesda `.ba2` archives.
- [Vortex repository](https://github.com/Nexus-Mods/Vortex)
- [Vortex API package source](https://github.com/Nexus-Mods/Vortex/tree/master/packages/vortex-api) - API implementation and TypeScript definitions.
- [Vortex wiki](https://github.com/Nexus-Mods/Vortex/wiki)
- [How to test a game extension](https://github.com/Nexus-Mods/Vortex/wiki/How-to-test-a-game-extension)
- [Creating a game extension](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Creating-a-game-extension)
- [Introduction to Vortex extensions](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Introduction-to-Vortex-extensions)
- [Creating a theme](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Creating-a-theme)
- [Game detection](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Game-detection)
- [Adding a main page](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Adding-a-main-page)
- [Adding a load-order page](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Adding-a-load-order-page)
- [Building UI with Vortex and React](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Building-UI-with-Vortex-and-React)
- [Packaging an extension](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Packaging-an-extension)
- [API events](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-Reference-API-events)
- [Icons](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-Reference-Icons)
- [Styles](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-Reference-Styles)
- [How to package a game extension](https://github.com/Nexus-Mods/Vortex/wiki/How-to-package-a-game-extension)
- [How to upload an extension to Nexus](https://github.com/Nexus-Mods/Vortex/wiki/How-to-upload-an-extension-to-nexus)

## Key Vortex APIs used here

- `vortex-api`: game registration, settings reducers, Redux/state selectors, notifications, file helpers, logging, settings UI, and extension lifecycle.
- `react` / `react-redux`: settings UI and Redux connection.
- `winapi-bindings`: Windows game discovery and registry access.
- `semver`: extension migration/version checks.
- `vortex-parse-ini`: Fallout 76 INI reading and writing.

Use Vortex APIs through the imports already established in `index.js`. If an API is unfamiliar, check the installed Vortex sources/types or Vortex documentation rather than inventing a signature.

## Project layout

- `index.js`: extension entry point. Registers the game, installer, migration, settings panel and event handlers; all behavior lives in `lib/`.
- `lib/game.js`: constants shared by the modules (game ids, INI paths, standard Data folders, settings key).
- `lib/installer.js`: install destination logic (Data/ prefix and wrapper-folder stripping), the `ba2archives` attribute, the game-folder mod type for DLL proxies, and keeping the user's `.ini` files on a mod update or reinstall.
- `lib/root-mod.js`: recognises DLL proxies that belong in the game folder (`dxgi.dll`) and finds the ones an install would overwrite.
- `lib/ba2.js`: reads the `.ba2` files a mod ships through the vendored BA2 reader (`lib/vendor/ba2-toolkit.cjs`, built from `third_party/ba2-toolkit`). Reporting only: it returns what each archive is, logs it, and never fails an install. The installer turns the unreadable ones into one notification per install (stable id, mod name plus file names), because the log alone looks like nothing being wrong.
- `third_party/ba2-toolkit`: vendored upstream source (GPL-3.0-or-later) of the BA2 reader; see its `VENDORED.md` for provenance and the update steps.
- `scripts/build-vendor.js`: esbuild build that turns that TypeScript ESM source into the CommonJS bundle the extension ships (`npm run build:vendor`).
- `lib/ini-rescue.js`: copies the `.ini` files of a mod that is about to be replaced out of the game folder, into `My Games/Fallout 76/ini-rescue`, because Vortex undeploys the old mod before the new archive is installed. The list of files comes from the mod's staging folder (`selectors.installPathForGame`), which mirrors `Data/` and is what Vortex deletes right after the removal, so no mod attribute records it.
- `lib/custom-ini.js`: owns `Fallout76Custom.ini`: creates it when missing, keeps `sResourceArchive2List` in step with the profile, serializes writes, and keeps a one-time `.bak` of the original file.
- `lib/mod-order.js`: reads `mod-order.txt` (next to that INI) and moves the archives it lists to the end of `sResourceArchive2List`, where the game lets them override earlier archives.
- `lib/discovery.js`: game discovery and executable choice (Steam, Xbox, Bethesda.net registry).
- `lib/settings.js`: settings reducer and the Mods-page toggle.
- `lib/migration.js`: the 2.0.0 migration that backfills `ba2archives`, and the 2.5.0 one that switches mods shipping a root `.dll` to `MOD_TYPE_ROOT` (installed before the type existed, they were staged as `Data/` mods and deploy where the game loads nothing).
- `info.json`: extension metadata and version.
- `CHANGELOG.md`: curated, user-facing release notes; the release workflow publishes the section for the released version.
- `README.md`: user-facing features, settings and troubleshooting.
- `test/`: Node test-runner suites, one file per module, plus `test/helpers/vortex-stub.js` (Vortex-only modules) and `test/helpers/context.js` (a recording extension context for the `index.js` wiring tests).
- `scripts/package.js`: builds `dist/Vortex_Fallout76-<version>.zip` for local testing in Vortex (`npm run package`).
- `assets/`: game and tool images.

Keep `index.js` to wiring only. Behavior belongs in a `lib/` module so tests can
require it directly: there are no test-only exports. Tests reach Vortex-only
modules (`vortex-api`, `react`, `winapi-bindings`, ...) through
`test/helpers/vortex-stub.js` rather than stubbing them per file.

## Development rules

- Follow CommonJS conventions and the existing module style.
- Keep functions focused and pure when practical. Installer content transformations should remain testable outside Vortex.
- Use `async`/`await` for new asynchronous code when it improves readability, but preserve the existing Bluebird/Vortex conventions where they are already in use.
- Treat Vortex state and mod metadata as potentially incomplete. Uninstalled mods may leave stale profile state; missing records, attributes, and folders must not crash the extension.
- Use `util.getSafe` or explicit existence checks for nested Vortex state.
- `profile-did-change` passes only the new active profile id, as `events.emit('profile-did-change', current)`: it can be `undefined` (last profile deleted, cancelled switch), it fires at startup, and it also fires for other games' profiles. Resolve the id and filter by `gameId` before acting on it, the way `index.js` does.
- Preserve unknown/manual INI entries unless the setting or behavior explicitly requires removing them.
- Archive order comes from `mod-order.txt`, never from a list in code. Mods that have to load last (HUDModLoader, ChatMod) are named in that file's shipped defaults; the extension only moves them, so users can reorder or drop them without a code change.
- Preserve file formatting when editing text INIs:
  - Retain existing line endings where practical.
  - Preserve BOMs.
  - Do not rewrite a file when its content is unchanged.
- Use case-insensitive and separator-normalized matching for Windows/game archive paths.
- Avoid broad wrapper-folder stripping. Do not change destination behavior without first checking `test/install-paths.test.js`.
- Avoid direct mutation of shared Vortex state unless dispatching or documented state mutation patterns require it.
- Keep notifications user-facing and actionable. Use stable notification IDs.
- Keep `Fallout76Custom.ini` access inside `lib/custom-ini.js`. It serializes read-modify-write cycles (concurrent rewrites would save a list built from a stale read), writes through a `.tmp` file plus rename so a crash cannot leave a half-written INI, and keeps the user's original as `Fallout76Custom.ini.bak`.
- A mod's own `.ini` files belong to the user once deployed. Vortex replaces an updated mod by removing the old one first (`will-remove-mods`, then the undeployment), so the deployed copy is gone before the installer runs: the files are rescued on `will-remove-mods` and `lib/installer.js` writes them over the extracted versions. Both sides find the deployed file through the mod's type, never by assuming `Data/`: `MOD_TYPE_ROOT` deploys into the game folder (XSCAL's `xscal.ini` sits next to the executable), everything else under `Data/`, and root mods' rescue copies are filed under `ini-rescue/root/` because their destinations are game-folder-relative and would otherwise collide with a `Data/` mod's copy of the same name. An update that stops shipping the DLL keeps its old type, so `replacedModType` is read as well as the incoming archive's shape. Keep that ordering; reading the deployed file inside the installer only works for the variant flow, where nothing was removed. Do not reintroduce an attribute listing a mod's `.ini` files: the staging folder is already the exact list, and it covers mods installed by any earlier version. Copies are recorded as absolute paths tagged with the install's `archiveId` and dropped on `did-install-mod` only for that archive, so an install that fails, or one still running, never loses them; a destination whose copy could not be written into the install is not recorded at all. The ordering is confirmed in Vortex source, not assumed: `ExtensionManager.emitAndAwait` passes a tagged `enqueue` to the emitter and awaits everything an `onAsync` listener returns, and `mod_management/eventHandlers.ts` (`onRemoveMods`) chains `emitAndAwait("will-remove-mods", …).then(() => undeployMods(...))` before `will-remove-mod` and the staging `fs.removeAsync`. The replace flow reaches it through `api.events.emit("remove-mod", …, { willBeReplaced: true, reason: "version_update" })` in `InstallManager`. So the handler must stay registered with `context.api.onAsync` in `once()`: on `events.on` it would be fire-and-forget and the deployed files would already be gone when it runs.
- An update and a reinstall take the same install path, so `classifyInstall` compares the replaced mod with its download record: same `fileId`, then same `fileMD5`, then same archive file name. Read Nexus ids from `download.modInfo.nexus.ids` (that is where `queryDLInfo` writes them); `modInfo.ids` and a plain `modInfo.fileId` are legacy shapes kept as fallbacks, and reading only the plain one classified every install as an update. The returned `rule` names the signal that decided, and the installer logs it. Anything it cannot identify counts as an update, because keeping the user's `.ini` is the safe side of a wrong guess. Do not make a reinstall preserve files silently: reinstalling is how a user gets the mod's own `.ini` back, so the installer asks with its own dialog ("Overwrite .ini's", ticked by default) and only when there is a copy to keep. Vortex's replace/variant dialog is core UI with no extension hook; that is why the question is a second dialog. Unattended installs take the default and never open it. A kept copy is dropped from `did-install-mod` and never by the installer: when an install fails the old mod is already removed, so that copy is the only one of the user's edits left.
- Extension code must never `require` anything under `third_party/`: that source is TypeScript ESM and Vortex only loads CommonJS. Go through `lib/ba2.js`, which loads the bundled `lib/vendor/ba2-toolkit.cjs` lazily so a packaging mistake costs the archive checks instead of the whole extension. `lib/vendor/ba2-toolkit.cjs` is generated and committed: after changing the vendored source, the entry (`scripts/vendor-entry.js`) or the file list in `scripts/build-vendor.js`, run `npm run build:vendor`. `test/ba2.test.js` compares the hash of the inputs recorded in the bundle's banner with the current sources, so a stale bundle fails the suite rather than shipping. esbuild is a dev dependency only; the extension itself still has no runtime dependencies and `npm test`/`npm run package` must keep working without an install.
- A `.dll` directly in an archive's root is a DLL proxy (`dxgi.dll`), not a `Data/` file: the game loads it from its own folder, so the installer emits `setmodtype` with `MOD_TYPE_ROOT` and the mod deploys there instead. The type is registered in `index.js` (`getPath` is the discovered game path, `test` is always false so nothing is claimed by accident) rather than reusing Vortex's `dinput` type, so no other extension has to be enabled. `.dll` is also in `MOD_ROOT_EXTENSIONS`, which is what strips a packaging wrapper from `XSCAL/dxgi.dll`. Two mods cannot provide the same DLL, so an install whose DLL name is already in the game folder is refused with `util.UserCanceled` and a notification naming the owning mod (XSCAL vs ZFE is the real case): the check is the file on disk, because a mod installed by an older version records nothing, and `rootDlls` only improves the message. Never resolve this by overwriting, and never let the install continue and deploy second. Mods installed before the type existed are repaired by `migrateDllMods` in `lib/migration.js`, which mirrors the installer's rule (a DLL at the mod root, or in the wrapper folder the installer strips) and records `rootDlls` for the conflict message; it only changes the type, so the files move on the next deployment.
- Never let the INI parser create the file it writes. Vortex's Windows format applies only the changed keys through `WritePrivateProfileString`, so it edits the file at the path it is given and keeps that file's encoding and BOM; a path that does not exist yet yields a file containing nothing but the touched keys, in Windows' default encoding. The `.tmp` file is therefore a byte copy of the original before the parser touches it.
- Log caught operational errors with Vortex's `log` API instead of silently discarding them. When the user can act on the failure (an unreadable or unwritable INI), also raise a notification: a log-only failure looks identical to a broken mod.
- Anything the extension loads at runtime must be listed in `FILES` in `scripts/package.js` (currently `index.js info.json assets LICENSE README.md lib`). That is the only copy of the list: the release workflow runs `npm run package` and uploads its output, so local and released builds cannot diverge.
- The archive is written by `scripts/zip.js`, not by an external archiver. Both `zip` and PowerShell's `Compress-Archive` produce platform-dependent output, and Compress-Archive wrote backslashes into the local header while the central directory kept slashes, which some readers reject. Keep the writer dependency-free and deterministic.

## Fallout 76 specifics

- The game ID is `fallout76`.
- Steam app ID: `1151340`.
- Xbox package ID: `BethesdaSoftworks.Fallout76-PC`.
- The default mod-data folder is `Data`.
- Fallout 76 archive files use `.ba2`.
- Standard Data subfolders include `interface`, `meshes`, `music`, `scripts`, `sound`, `strings`, `textures`, `materials`, `programs`, `video`, and `vis`; their internal structure must be retained.
- `Fallout76Custom.ini` is maintained in `My Games/Fallout 76` under the Vortex documents path.
- Game executable detection must support Steam (`Fallout76.exe`) and Xbox (`Project76_GamePass.exe`).

## Testing

Run tests with Node.js 20+ (Node's built-in test runner). `engines` in `package.json` declares that floor and CI runs the suite on Node 20 and 22; the extension itself runs on the Node bundled with Vortex. From the repository root:

```powershell
npm test
```

`npm test` runs the `test` script from `package.json`, which is the bare form of:

```powershell
node --test
```

With no path argument the runner discovers the test files itself, so this is the supported way to run the suite and the same command CI runs. Do not pass a directory or a glob (`test/`, `test/*.test.js`): Node's handling of path arguments has changed across versions, and on Windows the shell does not expand the glob, so it reaches Node literally.

The tests stub Vortex-only modules so pure installer behavior can run in plain Node.js. Do not add Vortex runtime dependencies to test setup when a stub or pure function is sufficient.

CI also runs a `package` job: `npm run package`, then a check that the archive's name matches `info.json`, that it passes an integrity test, that every `lib/*.js` module and an `assets/` file are inside it, and that no `test/`, `scripts/` or `dist/` entry shipped.

Before completing changes:

1. Run the complete test suite with `npm test`.
2. Run `git diff --check` in the repository.
3. Review the diff to ensure only intended files changed.
4. Run the extension through Vortex and verify the specific behavior when Vortex runtime behavior, state shape, or Electron/Windows integration may be involved (see [Verifying in Vortex](#verifying-in-vortex)).

## Verifying in Vortex

No test in this repository can start Vortex, so anything that depends on Vortex
state, deployment, or Windows paths has to be checked by hand. Run this matrix
against a scratch profile after touching installer, INI or event code, and say in
the pull request what was not checked.

| Scenario | Expected |
| --- | --- |
| No `Fallout76Custom.ini` | Created with `[Archive]`, an empty `sResourceArchive2List`, and `bInvalidateOlderFiles=1` |
| Enable a `.ba2` mod | Its archives appear in `sResourceArchive2List` |
| Disable it, toggle on | Its archives are removed |
| Disable it, toggle off | Its archives are removed, every other entry survives |
| Hand-written entry in the list | Preserved with the toggle off, removed with the toggle on |
| HUDModLoader and Text Chat installed | List ends with `HUDModLoader.ba2,ChatMod.ba2`, in that order |
| `mod-order.txt` names only HUDModLoader | `HUDModLoader.ba2` is the last entry |
| Deploy without a profile change | List still matches the enabled mods |
| Switch to another profile without deploying | List matches the newly active profile |
| First rewrite after install | `Fallout76Custom.ini.bak` exists and holds the pre-extension file |
| Uninstall the mod | Its archives are removed |
| Reinstall and re-enable it | Archives come back, with no duplicates |
| Update a mod that ships an `.ini` you edited, setting on | The edited `.ini` is still deployed with your content; the rest of the update deploys |
| Update the same mod, setting off | The `.ini` from the update is deployed |
| Reinstall the same mod file, `.ini` edited | A prompt with "Overwrite .ini's" ticked; continuing deploys the mod's own `.ini` files |
| Reinstall again, checkbox unticked | The edited `.ini` is deployed, and the next reinstall asks again |
| Install a mod shipping `dxgi.dll` (XSCAL) | Files land in the game folder, not `Data/`; the mod shows the "Game Folder (DLL)" type |
| Install a second mod shipping `dxgi.dll` (ZFE) | Refused: notification names the other mod and says to disable it and deploy first |
| Update from 2.4.0 with XSCAL installed | A notification names it, its type becomes "Game Folder (DLL)", and deploying moves `dxgi.dll` out of `Data/` |
| Launch the game | The executable Vortex picked exists (Steam or Game Pass) |

## Change checklist

- Preserve game discovery for both Steam and Xbox.
- Preserve `Fallout76Custom.ini` archive filtering semantics.
- Add or update tests for installer layout changes.
- Update `README.md` or metadata only when user-visible or version behavior changes.

## Commits and generated files

- Do not commit secrets, Vortex state, game installations, or temporary test files.
- Do not commit `dist/` (local packages from `npm run package`) or `node_modules/`; both are git-ignored.
- Keep comments accurate and concise; remove comments that duplicate obvious code.
- If a change alters a behavior documented in tests, update the relevant test rather than weakening assertions.
