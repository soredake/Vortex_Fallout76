# Vortex Fallout 76

An extension for [Vortex](https://www.nexusmods.com/about/vortex/) that registers
Fallout 76 as a manageable game, installs its mods into `Data`, and keeps the
platform's custom INI in sync with whatever is currently deployed.

It succeeds the earlier Fallout 76 extension by Netrve, rebuilt around Vortex's
current extension API.

## What it does

- **Game discovery** — finds Fallout 76 through Steam, the Xbox app (`Project76_GamePass.exe`),
  or the Bethesda.net uninstall registry key, and picks the matching executable.
- **Mod installation** — copies files into the game's `Data` folder, stripping a
  redundant `Data/` prefix and a single packaging wrapper folder
  (`ModName/ModName.ba2`), while keeping functional folders such as
  `XSCAL/Plugins`. Readme files (`readme*`) are left out: they are documentation,
  not game content.
- **Conflict refusal** — installing a mod whose file is already deployed by another
  mod is refused, with a message naming the file and the mod that provides it. This
  includes `.swf` files packed inside `.ba2` archives, which the deployment manifest
  cannot see. Disable that mod and deploy so its file is removed, then install this
  mod again.
- **Archive tracking** — records every `.ba2` a mod ships, so enabling and
  disabling mods actually changes what the game loads. Each archive is read while it
  is installed: a damaged one refuses the install with the file named, and one in a
  layout the reader does not implement is only reported and installed anyway.
- **DLL mods** — a mod that ships a DLL in its archive root (`dxgi.dll`, the XSCAL
  family) is installed into the game folder itself instead of `Data/`. Installing a
  second mod that would put a different file under the same name is refused with a
  message naming the mod that owns it, because the game can only load one of them.
- **HUDModLoader support** — a HUD mod installed through Vortex is added to
  `Data/hudmodloader.ini`, the list HUDModLoader loads widgets from. A widget is an
  `interface/*.swf` shipped loose in the mod archive or inside one of its `.ba2`
  files whose ActionScript embeds the HUDTools classes (`SharedHUDTools` and its
  Shared API dependencies) or asserts `requires-HUDMenu-host!` because it needs the
  loader's HUDMenu host, and its line is the file name without the `.swf`
  extension. Checking the ActionScript is what keeps the game's own interface SWFs,
  which share the prerequisite classes, out of the list; the map-menu replacement
  `mapmenu.swf` (used by UniMap) is excluded by name as well, and so is everything
  Text Chat ships, because Text Chat is the mod that hands the HUD to HUDModLoader
  and its SWFs carry the HUDTools classes the game's own HUD is built from. No table
  of mod names is maintained, and an entry is never duplicated, including against a
  hand-written line that keeps `.swf`. Disabling or uninstalling a mod removes its
  line, and lines that belong to no installed mod are left untouched.
- **Text Chat support** — Text Chat (Nexus 151) takes over the HUDMenu, so every
  other HUD mod has to load through HUDModLoader (Nexus 3144). While both mods are
  enabled, HUDModLoader is listed in `[hudModListSettings]` `hudModList` in Text
  Chat's `Data/configuration/chatmod.ini`, which is what makes Text Chat hand the HUD
  to it. The value is added at the end of an existing list and never duplicated; the
  rest of the file, its line endings, BOM and other settings are left byte-identical.
  Disabling or uninstalling HUDModLoader takes the value out again. Text Chat only
  writes the file on its first launch and nothing here runs while the game is open,
  so a missing `chatmod.ini` is created with just that setting; the removal side
  never creates one. Text Chat and HUDModLoader both ship `interface/hudmenu.swf`,
  and that one name is allowed to be installed over: Text Chat replaces the menu and
  its replacement loads HUDModLoader, so either copy works and the two mods are not
  reported as conflicting.
- **UniMap support** — a UniMap map book mod installed through Vortex is added to
  `Data/UniMapConfig.xml`, the list UniMap loads map books from. A map book is a
  `UniMap_MapBooks/*.xml` file shipped loose in the mod archive, and its entry is
  the `<MapBook>` element with the file path and the number of pages read from the
  XML's `<Map Page="N">` elements. A book whose file name contains `Pitt` goes to
  `<MapBooksPitt>` instead, as `<MapBookPitt>`: The Pitt maps are a list of their own,
  and a book in the wrong list never shows on its map. No table of mod names is
  maintained, and an
  entry is never duplicated, including against the shipped sample or a
  hand-written entry. Disabling or uninstalling a mod removes its map books, and
  they stay removed after a deployment restores UniMap's copy of the file. Entries
  that belong to no installed mod are left untouched.
- **INI maintenance** — creates the right custom INI when missing (including the
  `bInvalidateOlderFiles=1` line mods need): Steam and Bethesda.net installs use
  `Fallout76Custom.ini`; Xbox/Game Pass uses `Project76Custom.ini`. The choice follows
  the executable in the discovered game folder. `sResourceArchive2List` is kept in sync
  after every profile change and deployment.
- **Your config files survive mod updates** — when a mod that ships `.ini` files or
  `UniMapConfig.xml` is updated, the copies already in the game folder are kept, so
  the edits you made are not replaced by the update. No other XML file is kept.
  Reinstalling a mod still puts the mod's own files back.

## Installation

### Vortex install (easy)

- In Vortex, locate Fallout 76 in the Games tab.
- Click on the game tile to manage it, and install the extension when prompted.
- Click the prompt to restart Vortex.

### Vortex install (advanced)

- Enable advanced mode in Vortex's settings.
- Open the Extensions tab.
- Drop the release archive into the "drop zone" at the bottom of the page.
- Click the prompt to restart Vortex.

### Manual install

Extract the archive to `%appdata%\Vortex\plugins\game-fallout76`.

## Settings

The extension adds three options to Vortex's **Mods** settings page, visible while
Fallout 76 is the active game:

**Remove disabled mod archives from INI** (on by default)

| State | Effect on `sResourceArchive2List` |
| --- | --- |
| Enabled | Only archives provided by enabled mods are kept. Archives from disabled or uninstalled mods are removed, and manual entries you added by hand are removed too. |
| Disabled | Archives from enabled mods are added, archives from disabled mods are removed, and any other entry in the file is preserved. |

If you maintain `sResourceArchive2List` by hand alongside mods, turn this off.

**Shorten `sResourceArchive2List` when it is too long** (on by default)

The game stops reading `sResourceArchive2List` after 255 characters, so archives
listed past that point never load. That is what breaks mods that need
`HUDModLoader.ba2` once enough other archives are installed.

| State | Effect on `sResourceArchive2List` |
| --- | --- |
| Enabled | When the list is longer than 255 characters, every archive gets a hardlink with a very short name (`0.ba2`, `1.ba2`, … `z.ba2`, `10.ba2`, …) in `Data`, and the INI lists the short names. Nothing is deleted, the original `.ba2` files stay where they are, and the mapping is kept in `Data/vortex_archive_links.json` so later deployments reuse the same names. If even short names exceed 255 characters, Vortex warns you. |
| Disabled | The list is written with full archive names and may be truncated by the game. Vortex warns you when it is over the limit. |

Short links are removed again when their archive leaves the list (mod disabled or
uninstalled). Turn this off if you prefer to manage the length yourself.

**Keep config changes when a mod is updated** (on by default)

| State | Effect on a mod's config files |
| --- | --- |
| Enabled | Updating a mod keeps the `.ini` files and `UniMapConfig.xml` you already have in the game folder, so your edits survive the update. Reinstalling the mod still restores the files it ships. |
| Disabled | An update overwrites those files with the ones from the archive. |

The config files to keep are read from the mod's own staging folder, so this also
covers mods installed by earlier versions of this extension. Only `.ini` files and
`UniMapConfig.xml` are kept; other XML files always come from the update.
Turning the option off is the way to take the mod's own config files when an
update changes them.

Reinstalling a mod that ships config files asks once, right after Vortex's own
"replace the existing mod / install as a variant" dialog:

- **Overwrite config files** is ticked, so continuing puts the mod's own files back —
  the way a reinstall is expected to work.
- Untick it to keep the config files you edited for that install only; nothing is
  remembered, so the next reinstall asks again.

The checkbox is a separate dialog because Vortex's replace/variant dialog is part
of Vortex itself and has no room for extension options. Installs Vortex runs
without asking anything (a collection, a queued install) overwrite, which is what
the ticked default would have done.

## Archive load order (`mod-order.txt`)

Fallout 76 gives priority to the **last** archive in `sResourceArchive2List`: when two
archives ship the same file, the later one wins. Some mods depend on that position,
so the extension keeps a plain-text order file next to the INI:

```
%USERPROFILE%\Documents\My Games\Fallout 76\mod-order.txt
```

The extension creates this file on first run with recommended archive-order entries.
The current recommendations are listed in the file itself.

- Archives named in the file are moved to the **end** of the list, in the order the
  file lists them, so the last line ends up last. Everything else keeps the
  extension's stable name order before them.
- Names are matched regardless of case, and only take effect when a mod actually
  provides that archive, so the file is harmless when those mods are not installed.
- [HUDModLoader](https://www.nexusmods.com/fallout76/mods/3144) has to be last; with
  the text chat mod, `ChatMod.ba2` has to be last instead — which is why it is the
  final line. Delete a line to drop that override.
- The extension adds missing recommended entries to existing order files once. It
  keeps existing lines and their order; after that, you can remove or rearrange entries
  without them being restored on later starts.

## Troubleshooting

- **Mods are installed but nothing loads.** Open the custom INI under
  `%USERPROFILE%\Documents\My Games\Fallout 76`: `Fallout76Custom.ini` for Steam or
  Bethesda.net, `Project76Custom.ini` for Xbox/Game Pass. Check that `[Archive]`
  contains `bInvalidateOlderFiles=1` and that `sResourceArchive2List` lists your
  `.ba2` files. If the extension cannot read or write that file, Vortex shows an error
  notification.
- **A mod is refused because another mod provides one of its files.** The notification
  names the file and, when the deployment manifest knows it, the mod. Disable that mod
  and deploy so its file is removed, then install this mod again. An update of the same
  mod is not a conflict: the files of the version being replaced are not compared.
- **A mod's files end up in the wrong folder.** The installer strips one wrapper
  folder and any leading `Data/`. An archive with two top-level content folders is
  left untouched on purpose rather than guessed at.
- **The archive list looks stale after a manual deployment.** Click Deploy again;
  the list is refreshed when deployment finishes.
- **An update replaced my config edits.** The update keeps the files that are
  already deployed; make sure **Keep config changes when a mod is updated** is on,
  and reinstall the mod to get its own `.ini` files and `UniMapConfig.xml` back.
- **A mod that must load last is not last.** Check `mod-order.txt` next to the INI:
  archives are moved to the end of `sResourceArchive2List` in the order that file
  lists them, and an archive is only moved if a mod actually provides it.
- **A HUD mod does not appear in `hudmodloader.ini`.** The widget has to be an
  `.swf` directly inside `interface/`, either loose in the mod archive or inside one
  of its `.ba2` files, and its ActionScript has to embed the HUDTools classes
  (`SharedHUDTools`, `Shared.GlobalFunc`, `Shared.HUDModes`,
  `Shared.AS3.Data.BSUIDataManager`, `Shared.AS3.Data.UIDataFromClient`) or assert
  `requires-HUDMenu-host!` for a build that needs the loader's HUDMenu host; the line
  is its file name without `.swf`. A mod that puts the file in a subfolder, omits
  both, or ships some other interface SWF has to be added to `hudmodloader.ini`
  by hand, as HUDModLoader's own instructions say. Text Chat's own SWFs are never
  listed, even though they carry the HUDTools classes: Text Chat is the mod that
  hands the HUD to HUDModLoader, so it cannot also be a widget in it. A line an
  earlier version wrote is removed from `hudmodloader.ini` on the next update.
- **A HUD mod was not installed because of `interface/hudmenu.swf`.** Only Text Chat
  and HUDModLoader may share that file name, because Text Chat's replacement menu is
  what loads HUDModLoader. Any other mod that ships `interface/hudmenu.swf` next to
  one of them is still refused, so it has to be built against the loader's HUDMenu
  host instead.
- **A UniMap map book does not appear in `UniMapConfig.xml`.** The map book XML has to
  be loose in the mod archive, inside a `UniMap_MapBooks/` folder; it is not read out of
  a `.ba2` file. The entry is the file path and the page count from the XML's
  `<Map Page="N">` elements, and a book whose page count cannot be read is left out
  rather than listed with the wrong number of pages. A mod that puts the XML elsewhere
  has to be added to `UniMapConfig.xml` by hand.

## Development

See [docs/development-guide.md](docs/development-guide.md) for the repository layout,
Vortex API references and Fallout 76 integration facts. See [AGENTS.md](AGENTS.md) for
agent coding conventions and the manual verification checklist.

```bash
npm test
```

Tests run on Node.js 22+, need no dependencies, and stub the Vortex runtime so the
extension logic can be exercised outside Vortex.

`npm install` also points git at the committed `.githooks`, so a commit rebuilds the
vendored bundle, runs the tests and fails when the rebuilt bundle is not staged. The
hook is a local convenience only; CI runs the same gates on a fresh checkout, so a
tree without it is still covered.

### BA2 reader

Reading `.ba2` archives uses [ba2-toolkit](https://github.com/soredake/ba2-toolkit)
(GPL-3.0, like this extension). Upstream is TypeScript ESM and is not published to
npm, so its reading modules are vendored under `third_party/ba2-toolkit` and
bundled into the committed CommonJS file `lib/vendor/ba2-toolkit.cjs`. After
changing that source, or its entry (`scripts/vendor-entry.js`), run:

```bash
npm install          # once: esbuild is a dev dependency
npm run build:vendor
```

The bundle records a hash of its inputs and `npm test` fails when it no longer
matches, so a stale bundle cannot ship. `npm test` and `npm run package` themselves
still need no install.

## Credits

- torokoshka ([GitHub](https://github.com/soredake/) | [Nexus Mods](https://www.nexusmods.com/profile/torokoshka)) — current maintainer
- Netrve — original adaption to Fallout 76
- Pickysaurus ([GitHub](https://github.com/Pickysaurus) | [Nexus Mods](https://www.nexusmods.com/skyrim/users/31179975)) — initial INI support
- MassimoMx ([GitHub](https://github.com/mxswat) | [Nexus Mods](https://www.nexusmods.com/fallout4/users/17996194)) — improved INI support
- FiatPax ([Nexus Mods](https://www.nexusmods.com/profile/FiatPax)) — improved Xbox/Game Pass support

Used imagery belongs in parts to Bethesda Softworks LLC and Blacktree Gaming LTD
respectively. The extension is based on the official Fallout 4 extension adapted
for Fallout 76, and as such falls under the GPL-v3 license.
