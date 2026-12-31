# Vortex Fallout 76

This extension registers Fallout 76 in Vortex as a game Vortex can manage: it finds
the installed game, installs mods into the right folder, and keeps the game's
custom INI in sync with whatever is currently deployed.

It is the successor of the earlier Fallout 76 extension by Netrve and
continues its role, rebuilt around Vortex's current extension API.

## What it does

- Finds Fallout 76 through Steam, the Xbox app (Game Pass) or the Bethesda.net
  installation, and picks the matching executable and data folder from what it
  actually finds.
- Installs mods into the game's `Data` folder, removing a redundant `Data/`
  prefix and a single packaging wrapper folder, while keeping functional folders
  such as `XSCAL/Plugins`.
- Refuses an install whose files another mod already deploys - including `.swf`
  files packed inside `.ba2` archives - instead of silently replacing them. The
  message names the file and the mod that provides it.
- Keeps the custom INI correct: creates `Fallout76Custom.ini` (Steam,
  Bethesda.net) or `Project76Custom.ini` (Xbox/Game Pass) when missing, adds the
  `bInvalidateOlderFiles=1` line mods need, and keeps `sResourceArchive2List` in
  sync with the enabled mods after every profile change and deployment.
- Reads every `.ba2` a mod ships, so enabling and disabling mods changes what
  the game loads. A damaged archive refuses the install with the file named; a
  layout the reader does not implement is reported and installed anyway.
- Installs DLL mods such as the XSCAL family into the game folder itself, and
  refuses an install that would put a second DLL of the same name there.
- Adds HUD widget mods to `hudmodloader.ini` and UniMap map books to
  `UniMapConfig.xml` automatically, and removes their entries when the mod is
  disabled or uninstalled. Entries nobody owns are left alone.
- Makes HUDModLoader actually load under Text Chat: while both are enabled,
  `hudmodloader` is added to `hudModList` in Text Chat's `chatmod.ini`, at the end
  of whatever is already there and never twice, and it is taken out again when
  HUDModLoader is disabled or uninstalled. The rest of that file is left as it is.
- Keeps your config files when a mod is updated: the `.ini` files and
  `UniMapConfig.xml` already in the game folder are not overwritten by an
  update, so your edits survive. Reinstalling the mod puts its own files back.

## Installation

Install it from Vortex: open the Games tab, find Fallout 76, click the game tile
and confirm the extension install when Vortex prompts. Restart Vortex when asked.

To install the archive by hand, extract it to `%appdata%\Vortex\plugins\game-fallout76`.
In Vortex's advanced mode you can also drop the archive onto the Extensions tab.

## Settings

The extension adds three options to Vortex's Mods settings page while Fallout 76 is
the active game:

- **Remove disabled mod archives from INI** (on by default) - only archives from
  enabled mods stay in `sResourceArchive2List`. Turn it off if you maintain that
  list by hand.
- **Shorten `sResourceArchive2List` when it is too long** (on by default) - the
  game ignores everything past 255 characters in that list. When it is longer,
  Vortex gives each archive a very short hardlink (like `0.ba2`, `1.ba2`…) and lists the
  short names instead, so every mod, including HUDModLoader-based ones, still
  loads. Original files are never touched.
- **Keep config changes when a mod is updated** (on by default) - an update
  leaves the `.ini` files and `UniMapConfig.xml` you already have in place. Turn
  it off to take the mod's own versions on every update.

## Load order

Fallout 76 gives priority to the last archive in `sResourceArchive2List`. A
plain-text file next to the INI,
`Documents\My Games\Fallout 76\mod-order.txt`, lists archives that must come last,
in order. The extension creates it with recommended entries. Existing order files
receive missing recommended entries once; their existing lines and order are
preserved, and subsequent edits are not restored.

## Requirements

- Vortex 1.11 or newer.
- Fallout 76 on Steam, Xbox/Game Pass or Bethesda.net.

## Troubleshooting

- **Mods install but nothing loads.** Check the custom INI under
  `Documents\My Games\Fallout 76`: `[Archive]` needs `bInvalidateOlderFiles=1`,
  and `sResourceArchive2List` must list your `.ba2` files.
- **A mod is refused because another mod provides one of its files.** Disable
  that mod, deploy so its file is removed, then install this mod again. An
  update of the same mod is never a conflict.
- **An update replaced my config edits.** Make sure **Keep config changes when a
  mod is updated** is on, then reinstall the mod to get its own files back.
- **A HUD widget or UniMap map book does not show up.** The widget has to be an
  `interface/*.swf` that embeds the HUDTools classes, the map book has to be a
  loose `UniMap_MapBooks/*.xml`; otherwise add the entry by hand as the loader's
  own instructions describe.

## Links

- HUDModLoader on Nexus Mods: https://www.nexusmods.com/fallout76/mods/3144
- Changelog: see the Changelog tab on this page.
