# Upstream links

Reference material for Vortex extension development. `AGENTS.md` keeps the rules; this
file is for looking something up. The facts this repository depends on are recorded with
their source in [invariants.md](invariants.md) — check those before trusting a wiki page
that may have moved on.

## This project's dependencies

- [ba2-toolkit](https://github.com/soredake/ba2-toolkit) — Bethesda BA2 reader, vendored
  and bundled here. See `third_party/ba2-toolkit/VENDORED.md`.
- [Vortex API type definitions](https://github.com/Nexus-Mods/Vortex/tree/master/packages/vortex-api)
  — the authoritative signatures. Note that the standalone `vortex-api` repository is
  archived; the package ships from Vortex as `@nexusmods/vortex-api`.

## Vortex sources worth reading

- [Vortex repository](https://github.com/Nexus-Mods/Vortex) — `src/renderer/src/extensions/`
  contains the behaviour this extension relies on (`mod_management`, `installer_fomod`,
  `modtype-*`).
- [Vortex wiki](https://github.com/Nexus-Mods/Vortex/wiki) — extension authoring
  overview.

## Wiki pages

- [How to test a game extension](https://github.com/Nexus-Mods/Vortex/wiki/How-to-test-a-game-extension)
- [Creating a game extension](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Creating-a-game-extension)
- [Introduction to Vortex extensions](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Introduction-to-Vortex-extensions)
- [Game detection](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Game-detection)
- [API events](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-Reference-API-events)
- [File Based Override Instructions](https://github.com/Nexus-Mods/Vortex/wiki/File-Based-Override-Instructions)
  — `setmodtype` and the other installer instruction types.
- [Packaging an extension](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Packaging-an-extension)
- [How to package a game extension](https://github.com/Nexus-Mods/Vortex/wiki/How-to-package-a-game-extension)
- [How to upload an extension to Nexus](https://github.com/Nexus-Mods/Vortex/wiki/How-to-upload-an-extension-to-nexus)

## UI

- [Adding a main page](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Adding-a-main-page)
- [Adding a load-order page](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Adding-a-load-order-page)
- [Building UI with Vortex and React](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Building-UI-with-Vortex-and-React)
- [Icons](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-Reference-Icons)
- [Styles](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-Reference-Styles)
- [Creating a theme](https://github.com/Nexus-Mods/Vortex/wiki/MODDINGWIKI-Developers-General-Creating-a-theme)
