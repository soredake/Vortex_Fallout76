# Verifying in Vortex

No test in this repository can start Vortex, so anything that depends on Vortex state,
deployment, or Windows paths has to be checked by hand. Run this matrix against a
scratch profile after touching installer, INI or event code, and say in the pull request
what you did not check.

| Scenario | Expected |
| --- | --- |
| No custom INI (Steam/Bethesda.net) | `Fallout76Custom.ini` is created with `[Archive]`, an empty `sResourceArchive2List`, and `bInvalidateOlderFiles=1` |
| No custom INI (Xbox/Game Pass) | `Project76Custom.ini` is created with `[Archive]`, an empty `sResourceArchive2List`, and `bInvalidateOlderFiles=1` |
| Game Pass archive refresh | Enabling a `.ba2` mod updates `Project76Custom.ini`, not `Fallout76Custom.ini` |
| Enable a `.ba2` mod | Its archives appear in `sResourceArchive2List` |
| Disable it, toggle on | Its archives are removed |
| Disable it, toggle off | Its archives are removed, every other entry survives |
| Shorten on, a long list is built | `sResourceArchive2List` is written with short names (`0.ba2`, `1.ba2`, …) and every original is still a hardlink in `Data`; no `__vx_*` files exist; `Data/vortex_archive_links.json` lists every original to its short name |
| Shorten on, a mod deployed with `0.ba2` | The real `0.ba2` is kept as a mod archive (not overwritten), and other archives still get short names |
| Shorten on, a real `0.ba2` file on disk not belonging to any mod | The real `0.ba2` is left untouched and the mod archive keeps its full name |
| Shortening off, a long list | The list keeps full names and a warning is shown |
| Disable shortening after the list was shortened | Stale `__vx_*`/short links are removed and the mapping file is deleted; the list is left as-is and warns if still too long |
| Disable every mod | All short links and the mapping file are removed when the list goes back to full names |
| Hand-written entry in the list | Preserved with the toggle off, removed with the toggle on |
| HUDModLoader and Text Chat installed | List ends with `HUDModLoader.ba2,ChatMod.ba2`, in that order |
| Install a HUD mod (e.g. BuffsMeter) | Its widget name (without `.swf`) appears in `Data/hudmodloader.ini` |
| Install a mod that replaces a game interface `.swf` without HUDTools or a HUDMenu-host assertion | No line is added: only SWFs embedding the HUDTools classes or asserting `requires-HUDMenu-host!` are widgets |
| Install Auto Casual Team's HUDModLoader build | `AutoCasualTeam` is added even though the SWF does not embed `SharedHUDTools` |
| Install a HUD mod that ships `interface/*.swf` loose in its archive | The same line is added, with no duplicate when HUDModLoader's ini already lists it |
| Install UniMap and Sample Maps, including an old `mapmenu` line in the INI | `mapmenu` is removed and not re-added; other lines remain intact |
| Install Text Chat (Nexus 151) | No Text Chat SWF appears in `hudmodloader.ini`, and a `TextChat` line an older version wrote is removed |
| Install Text Chat with HUDModLoader deployed, then HUDModLoader with Text Chat deployed | Neither install is refused over `interface/hudmenu.swf`; the game's HUD menu still comes up |
| Install a third mod that ships its own `interface/hudmenu.swf` | Refused: the error names the mod and the shared file |
| Disable that HUD mod and deploy | The line is removed |
| Re-enable it and deploy | The line comes back once |
| Uninstall that HUD mod and deploy | The line is removed, and stays removed after the deployment restores HUDModLoader's ini |
| Update from 2.5.0 with HUD mods installed | Their widget names appear on the first start after updating |
| Hand-written line in `hudmodloader.ini` | Preserved, including a missing trailing newline or a BOM |
| Text Chat and HUDModLoader enabled, `chatmod.ini` present | `[hudModListSettings]` `hudModList` ends with `hudmodloader`, and the rest of the file is unchanged |
| Same, with a populated `hudModList` | `hudmodloader` is appended at the end, with no duplicate, and the other entries are kept |
| Disable HUDModLoader and deploy | `hudmodloader` is removed from `hudModList` and the other entries stay |
| Uninstall HUDModLoader and deploy | `hudmodloader` is removed and stays gone |
| Re-enable HUDModLoader and deploy | `hudmodloader` comes back once |
| Text Chat and HUDModLoader enabled, no `chatmod.ini` | The file is created with `[hudModListSettings]` and `hudModList=hudmodloader` |
| Text Chat and HUDModLoader enabled, no `Data/configuration/` either | The folder and the file are created the same way |
| Hand-written line in `chatmod.ini` | Preserved, including a missing trailing newline or a BOM |
| Install a UniMap map book mod (a TZMap Unibook) | A `<MapBook Book="N">UniMap_MapBooks\<file>.xml</MapBook><MapPages Book="N">N</MapPages>` line appears inside `<MapBooks>` in `Data/UniMapConfig.xml`, and the page count matches the book's `<Map Page="N">` elements |
| Install a UniMap map book mod whose book file name contains `Pitt` | A `<MapBookPitt Book="N">UniMap_MapBooks\<file>.xml</MapBookPitt><MapPagesPitt Book="N">N</MapPagesPitt>` line appears inside `<MapBooksPitt>`, and no line for it is added to `<MapBooks>` |
| Install that mod again, or install a second mod with the same book | No duplicate entry |
| Install a book mod, then update it to a version whose book has more pages | The `<MapPages>` of its entry shows the new count, and the entry is not added again |
| The shipped sample book | Still listed, and not duplicated |
| Disable that map book mod and deploy | Its entry is removed |
| Uninstall that map book mod and deploy | Its entry is removed, and stays removed after the deployment restores UniMap's copy of the file |
| Update from 2.5.0 with a map book mod installed | Its books are listed on the first start after updating |
| Hand-written entry in `<MapBooks>` | Preserved, including a missing trailing newline or a BOM |
| A map book the extension cannot read the page count of | No entry is written for it, and the log says which file it was |
| Existing customized `mod-order.txt` without the migration marker | Missing recommended entries are added before HUDModLoader or ChatMod; existing lines and order are preserved. Remove an added line and restart: it stays removed |
| `mod-order.txt` names only HUDModLoader | `HUDModLoader.ba2` is the last entry |
| Deploy without a profile change | List still matches the enabled mods |
| Switch to another profile without deploying | List matches the newly active profile |
| First rewrite after install | The selected custom INI's `.bak` exists and holds the pre-extension file |
| Uninstall the mod | Its archives are removed |
| Reinstall and re-enable it | Archives come back, with no duplicates |
| Update a mod that ships an `.ini` you edited, setting on | The edited `.ini` is still deployed with your content; the rest of the update deploys |
| Update a mod that ships a `UniMapConfig.xml` you edited, setting on | The edited `UniMapConfig.xml` is still deployed; other XML files come from the update |
| Update the same mod, setting off | The `.ini` and `UniMapConfig.xml` from the update are deployed |
| Reinstall the same mod file, `.ini` edited | A prompt with "Overwrite config files" ticked; continuing deploys the mod's own `.ini` files |
| Reinstall again, checkbox unticked | The edited `.ini` is deployed, and the next reinstall asks again |
| Update a mod that deploys into the game folder (XSCAL) with its `.ini` edited | The edited `xscal.ini` beside `Fallout76.exe` is still there with your content |
| Install a mod shipping `dxgi.dll` (XSCAL) | Files land in the game folder, not `Data/`; the mod shows the "Game Folder (DLL)" type |
| Install a second mod shipping `dxgi.dll` (ZFE) | Refused: notification names the other mod and says to disable it and deploy first |
| Install a plain mod that ships a file another deployed mod already has | Refused: an error names the file and the other mod and says to disable it and deploy first |
| Update from 2.4.0 with XSCAL installed | A notification names it, its type becomes "Game Folder (DLL)", and deploying moves `dxgi.dll` out of `Data/` |
| Install a mod whose `.ba2` is damaged (truncate a copy, or cut a record out of it) | Refused: an error names the mod and the file, nothing is deployed |
| Install a mod whose `.ba2` the reader does not implement (another BA2 version) | The mod installs, and one warning says the archive could not be checked |
| Install a mod that keeps its `.ba2` in a subfolder (with another top-level folder beside it) | The `.ba2` lands directly in `Data/`, and the install says where it went |
| Launch the game | The executable Vortex picked exists (Steam or Game Pass) |

## Recording the check

The release script refuses to tag a version whose runtime changed after the last
recorded run of this matrix. After the matrix passes, run:

```bash
npm run record:vortex
```

That writes `docs/vortex-check.md` with the commit and the date; commit it with the
change. A later change to `lib/` or `index.js` makes the record stale, because those are
the files Vortex runs. Docs, tests and release scripts do not affect it.

## What this matrix cannot cover

- Anything that needs another extension: the DLL mod type and the install-time decisions
  are exercised through this extension only, so a conflict with `dinput` (Vortex's own
  "Engine Injector" type, which claims `dinput8.dll` archives first) has to be observed
  by installing such a mod.
- Deployment cleanup: whether Vortex removes a mod's old file after its type changes is
  Vortex's behaviour, not this extension's. Check the game folder before and after a
  deploy when a migration is involved.
- Notification rendering and collapsing (a repeated stable id replacing the one on
  screen) is Vortex UI behaviour; the payload is tested, the display is not.
