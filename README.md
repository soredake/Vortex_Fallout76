# Vortex Fallout 76

An extension for [Vortex](https://www.nexusmods.com/about/vortex/) that registers
Fallout 76 as a manageable game, installs its mods into `Data`, and keeps
`Fallout76Custom.ini` in sync with whatever is currently deployed.

## What it does

- **Game discovery** — finds Fallout 76 through Steam, the Xbox app (`Project76_GamePass.exe`),
  or the Bethesda.net uninstall registry key, and picks the matching executable.
- **Mod installation** — copies files into the game's `Data` folder, stripping a
  redundant `Data/` prefix and a single packaging wrapper folder
  (`ModName/ModName.ba2`), while keeping functional folders such as
  `XSCAL/Plugins`.
- **Archive tracking** — records every `.ba2` a mod ships, so enabling and
  disabling mods actually changes what the game loads.
- **INI maintenance** — creates `Fallout76Custom.ini` when missing (including the
  `bInvalidateOlderFiles=1` line mods need) and rewrites `sResourceArchive2List`
  after every profile change and every deployment.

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

The extension adds one option to Vortex's **Mods** settings page, visible while
Fallout 76 is the active game:

**Remove disabled mod archives from INI** (on by default)

| State | Effect on `sResourceArchive2List` |
| --- | --- |
| Enabled | Only archives provided by enabled mods are kept. Archives from disabled or uninstalled mods are removed, and manual entries you added by hand are removed too. |
| Disabled | Archives from enabled mods are added, archives from disabled mods are removed, and any other entry in the file is preserved. |

If you maintain `sResourceArchive2List` by hand alongside mods, turn this off.

## Troubleshooting

- **Mods are installed but nothing loads.** Open
  `%USERPROFILE%\Documents\My Games\Fallout 76\Fallout76Custom.ini` and check that
  the `[Archive]` section contains `bInvalidateOlderFiles=1` and that
  `sResourceArchive2List` lists your `.ba2` files. If the extension cannot read or
  write that file, Vortex shows an error notification.
- **A mod's files end up in the wrong folder.** The installer strips one wrapper
  folder and any leading `Data/`. An archive with two top-level content folders is
  left untouched on purpose rather than guessed at.
- **The archive list looks stale after a manual deployment.** Click Deploy again;
  the list is refreshed when deployment finishes.

## Development

See [AGENTS.md](AGENTS.md) for the repository layout, coding conventions and the
manual verification checklist used before a release.

```bash
npm test
```

Tests run on Node.js 22+, need no dependencies, and stub the Vortex runtime so the
extension logic can be exercised outside Vortex.

## Credits

- Netrve — original adaption to Fallout 76
- Pickysaurus ([GitHub](https://github.com/Pickysaurus) | [Nexus Mods](https://www.nexusmods.com/skyrim/users/31179975)) — initial INI support
- MassimoMx ([GitHub](https://github.com/mxswat) | [Nexus Mods](https://www.nexusmods.com/fallout4/users/17996194)) — improved INI support

Used imagery belongs in parts to Bethesda Softworks LLC and Blacktree Gaming LTD
respectively. The extension is based on the official Fallout 4 extension adapted
for Fallout 76, and as such falls under the GPL-v3 license.
