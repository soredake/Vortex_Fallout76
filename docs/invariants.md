# Invariants and why they exist

Background for the rules in `AGENTS.md`. Each section explains one rule there: Vortex
behaviour that was read from its source, the incident that produced the rule, and the
options that were rejected. The rules stay in `AGENTS.md` so they are always in view;
this file is read when changing the code they describe.

## The config rescue runs on will-remove-mods

Vortex removes the old mod before it installs the new archive. `onRemoveMods` in
`mod_management/eventHandlers.ts` chains `emitAndAwait("will-remove-mods", …)` and then
`undeployMods(...)`, followed by `will-remove-mod` and the staging `fs.removeAsync`. By
the time the installer runs, the deployed file the user edited is gone, so reading it
inside the installer only works for the variant flow, where nothing was removed.

`ExtensionManager.emitAndAwait` passes a tagged `enqueue` to the emitter and awaits
everything an `onAsync` listener returns, which is why the handler is registered with
`context.api.onAsync` inside `once()`. On `events.on` it would be fire-and-forget and
would run after the files were deleted. The replace flow reaches the event through
`api.events.emit("remove-mod", …, { willBeReplaced: true, reason: "version_update" })` in
`InstallManager`; an uninstall is final, so it is not rescued.

Which files to rescue comes from the mod's staging folder
(`selectors.installPathForGame`), which mirrors the deployment root and is exactly what
Vortex deletes. The rule is every `.ini` file plus exactly `UniMapConfig.xml`; other XML
files are mod data and must follow the update. An `iniFiles` attribute was tried first
and removed: it duplicated the folder, and mods installed before it existed had no
attribute at all.

The deployed path follows the mod type. `MOD_TYPE_ROOT` deploys into the game folder
(XSCAL's `xscal.ini` sits next to the executable), everything else under `Data/`.
Rescue copies of root mods are filed under `ini-rescue/root/`, because their
destinations are game-folder-relative and a `Data/` mod shipping `xscal.ini` would
otherwise share the path. An update that stops shipping the DLL keeps its old type —
nothing clears a type — so the installer also reads the replaced mod's type.

Copies are absolute paths tagged with the install's `archiveId` and dropped on
`did-install-mod` for that archive only. An install that fails, or one still running,
must never lose the user's last copy, so the installer itself never deletes them. A
destination whose copy could not be written into the install is not recorded at all.

## Events are not all awaited

`emitAndAwait` appends a tagged `enqueue` function to the emitter's arguments and the
`onAsync` wrapper looks for it: when the event was emitted with a plain
`api.events.emit(...)`, the listener still runs but Vortex shows an "Invalid event
handler" error (`ExtensionManager.onAsync`). `did-install-mod` is emitted that way, at
three call sites in `InstallManager`, so registering its listener with `onAsync` ended
every successful install in an error dialog — the install itself had completed and the
mod was installed, which is why it looked unrelated to the mod and repeated for every
install.

Only `will-remove-mods` and `did-deploy` go through `emitAndAwait`, and they are the
only listeners registered with `onAsync`; `gamemode-activated`, `profile-did-change`
and `did-install-mod` use `events.on`. The listener that drops the kept config copies
is fire-and-forget because nothing waits for it, which costs nothing: the copies are a
safety net, and leaving one behind is harmless.

## Update vs reinstall

Both take the same install path; the difference is what the user expects. A reinstall
should bring the mod's own config files back, an update should keep the edited ones —
so `classifyInstall` compares the replaced mod with its download record: same `fileId`,
then same `fileMD5`, then same archive file name.

Nexus ids live at `download.modInfo.nexus.ids`, which is where `queryDLInfo` writes
them; `modInfo.ids` and a plain `modInfo.fileId` are legacy shapes kept as fallbacks.
Reading only the plain one made every install look like an update, which is how this
chain came to exist. Whatever cannot be identified counts as an update, because keeping
the user's file is the safe side of a wrong guess, and the `rule` that decided is logged
so a report can be traced.

The reinstall question is a second dialog because Vortex's replace/variant dialog is
core UI with no extension hook. Unattended installs (a collection, a queued install)
take the default — overwrite — and never open it.

## Platform custom INI

Steam and Bethesda.net installs use `Fallout76Custom.ini`; Xbox/Game Pass installs use
`Project76Custom.ini`. `lib/discovery.js` selects the name from the executable in the
resolved game folder, and `lib/custom-ini.js` owns the resulting file because both the
game and the extension write it. Splitting "create" from "rewrite" put two writers on
one file and duplicated the error reporting.

Vortex's Windows INI format applies only the changed keys through
`WritePrivateProfileString`, which edits the file at the path it is given. Handing it a
path that does not exist produces a file holding nothing but the touched keys, in
Windows' default encoding and without the original BOM. The `.tmp` file is therefore a
byte copy of the original before the parser touches it, and the result is renamed into
place so a crash or a full disk leaves one complete version.

Rewrites are serialized: every one is read-modify-write, and two overlapping calls would
let the later one write a list built from a stale read (disable a mod, re-enable it
quickly, and its archives could vanish).

The `.bak` is taken once, before the first rewrite. The file commonly holds the user's
graphics, language and control tweaks, so a parser surprise should cost a restore rather
than their settings.

`sResourceArchive2List` is truncated by the game at 255 characters, so entries after
that point silently do not load — enough installed archives push `HUDModLoader.ba2`
and `ChatMod.ba2` out even though the INI lists them. Shortening replaces each entry
with a hardlink named `0.ba2`, `1.ba2` … `z.ba2`, `10.ba2` … in the same `Data`
folder; the originals stay where they are and the mapping in
`Data/vortex_archive_links.json` keeps the names stable across deployments, so
disabling one mod does not renumber the rest. If a mod's archive already uses a
short name, or if a candidate name is already taken by a real file on disk (with
`nlink === 1`), it is preserved and skipped so real files are never overwritten.
Links whose original has left the list are removed, and a link is only ever
created in `Data`, next to its original, because a hardlink cannot cross a volume.

## DLL mods deploy into the game folder

Fallout 76 loads a DLL proxy from the folder that contains `Fallout76.exe`; a copy under
`Data/` is never loaded, which is why an XSCAL installed as a `Data/` mod does nothing.

The mod type is registered in `index.js` with our own id instead of reusing Vortex's
`dinput` type ("Engine Injector"), so nothing depends on that extension staying enabled.
`test` returns false, so no mod is claimed by accident, and `getPath` is the discovered
game path. An archive with a `.dll` at its root is a DLL proxy, and a mod type is
all-or-nothing, so the whole mod deploys to the root: XSCAL's `xscal.ini` landing beside
`dxgi.dll` is correct. `.dll` is also in `MOD_ROOT_EXTENSIONS`, which is what strips a
packaging wrapper from `XSCAL/dxgi.dll`.

Because the type is all-or-nothing, a `.ba2` in such a mod would deploy next to the
executable, where the game loads no archives. Those files are therefore left out of
`ba2archives` and reported at install: listing them would look right and load nothing.
No shipping DLL mod does this; the case matters because the alternative is a silently
dead entry in sResourceArchive2List.

Two mods cannot provide the same DLL, because the game loads one file. The check is the
file on disk: a mod installed before the type existed records nothing, and a copy put
there by hand is just as much a conflict. The `rootDlls` attribute only supplies the
name for the message. The install is refused with `util.UserCanceled` after a
notification, so Vortex does not also offer an error report.

Mods installed before the type existed stay `Data/` mods because nothing clears a type,
and reinstalling or updating them does not change that either. `migrateDllMods` repairs
them once by dispatching `actions.setModType`, mirroring the installer's rule (a DLL at
the mod root, or in the wrapper folder the installer strips) so it fixes exactly what a
reinstall would. It only changes the type; the files move on the next deployment, which
is why it notifies.

## Plain mod conflicts are refused

Two plain mods that provide the same path cannot both work: `Data/` holds one file, so
deploying the second replaces the first mod's file and the first mod silently stops
doing what it did. The install is therefore refused, not left to load order:
`util.getManifest` for the default type names the mod that already deploys each shared
file, and the error says to disable that mod, deploy so its file is removed, and then
install this mod again. The mod being replaced is excluded, so updating or reinstalling
is not blocked by its own files.

The manifest is a best-effort record and may be missing or stale, so a read failure is
logged and skipped rather than failing an otherwise valid install, and a source with
no matching mod record is reported without a name.

A `.swf` packed inside a `.ba2` is not a manifest entry: the manifest records the
archive, not its members. Two different archives that both contain `interface/foo.swf`
would otherwise install cleanly, and the game would load only one of them. The
installer lists the `.swf` entries of the new mod's archives and of the archives other
mods already deploy (read from `Data/`), and refuses the install when a path is
provided on both sides, whether the other copy is loose or packed. The mod being
replaced is excluded here as well.

## The BA2 reader is vendored and bundled

Upstream (`soredake/ba2-toolkit`) is not published to npm, and its package ships only a
`dist/` the repository does not contain, so a `github:` dependency installs a package
with no `main`. The reading modules are copied into `third_party/` byte-for-byte at a
recorded commit and bundled by esbuild into one CommonJS file, because Vortex loads
CommonJS and upstream is TypeScript ESM.

The bundle is committed. Vortex never runs a build or an install, and this repository's
tests, packaging and CI all work on a clean checkout with no `npm install` and no
network; the bundle hash in its banner is what keeps that honest (`test/ba2.test.js`
fails when the vendored source and the bundle disagree). The hashed input list is
taken from esbuild's own resolve graph and recorded in
`lib/vendor/ba2-toolkit.inputs.json`, so a module upstream starts importing is
hashed without anyone updating a list by hand.

`extract.ts` is deliberately excluded: it starts worker threads from a file next to
itself (`new URL('./worker.js', import.meta.url)`), which a single-file bundle cannot
provide. The writer is not needed either. Update steps live in
`third_party/ba2-toolkit/VENDORED.md`.

## Archives are only loaded from Data

Fallout 76 resolves an `sResourceArchive2List` entry as a file in `Data/` and loads
nothing else: an archive in a subfolder of `Data/` never loads, however the entry is
spelled. The extension first wrote the subfolder path into the list on the theory that
the entry was a path relative to `Data/`; the user confirmed against the game that it is
not.

`moveArchivesToDataRoot` therefore installs such an archive as `Data/<name>.ba2`, and
the list names it by file name. Loose files stay where the mod put them: they are found
wherever they are, so only archives need moving. Two archives of one install that share
a file name cannot both be `Data/<name>.ba2`, and the entry could not tell them apart,
so that install is refused with both sources named instead of deploying one over the
other.

Mods installed earlier are only fixed by a reinstall: their staged archive is still in
the subfolder and the recorded `ba2archives` entry still carries the path.

## Archive order

Fallout 76 lets the last archive in `sResourceArchive2List` win a file conflict, so the
order is behaviour, not cosmetics. The list is sorted by archive name so which mod wins
does not depend on the order mods happened to be enabled, and `mod-order.txt` moves
named archives to the end. Mods that have to load last (HUDModLoader, ChatMod) are named
in that file's shipped defaults rather than in code, so a user can reorder or drop them
without a patch.
