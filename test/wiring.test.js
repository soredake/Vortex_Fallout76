'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');
const { makeContext } = require('./helpers/context');

const stub = install();
const tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-wiring-'));
stub.modules['vortex-api'].util.getVortexPath = () => tempRoot;
const { default: main } = require(path.join(__dirname, '..', 'index.js'));
test.after(() => {
  stub.restore();
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

test('main registers the game, installer, migration, settings and reducer', async () => {
  const { context, calls } = makeContext();

  assert.equal(main(context), true);

  assert.equal(calls.games.length, 1);
  assert.equal(calls.games[0].id, 'fallout76');
  assert.equal(calls.games[0].mergeMods, true);
  assert.equal(calls.games[0].queryModPath(), 'data');
  assert.deepEqual(calls.games[0].requiredFiles, ['Data']);
  assert.equal(typeof calls.games[0].executable, 'function');
  assert.equal(typeof calls.games[0].setup, 'function');

  assert.equal(calls.installers.length, 1);
  assert.equal(calls.installers[0][0], 'fallout76-installer');

  // The mod type that deploys DLL proxies into the game folder itself.
  assert.equal(calls.modTypes.length, 1);
  const [typeId, priority, isSupported, getPath, test, options] = calls.modTypes[0];
  assert.equal(typeId, 'fallout76-root');
  assert.equal(typeof priority, 'number');
  assert.equal(isSupported('fallout76'), true);
  assert.equal(isSupported('skyrim'), false);
  assert.equal(typeof getPath, 'function');
  assert.equal(await test([]), false, 'never claims a mod on its own');
  assert.equal(options.name, 'Game Folder (DLL)');

  // One per shipped repair: ba2archives (2.0.0), the game-folder DLL type (2.5.0),
  // HUD widget names (2.6.1, originally 2.6.0) and UniMap map books (2.6.0).
  assert.equal(calls.migrations.length, 4);
  calls.migrations.forEach((migration) => assert.equal(typeof migration, 'function'));
  assert.equal(calls.settings.length, 1);
  assert.deepEqual(calls.reducers[0][0], ['settings', 'fallout76']);
});

test('once() subscribes to the events that keep the archive list fresh', async () => {
  const { context, calls } = makeContext();
  main(context);

  assert.equal(typeof calls.once, 'function');
  calls.once();

  assert.equal(typeof calls.events['gamemode-activated'], 'function');
  assert.equal(typeof calls.events['profile-did-change'], 'function');
  assert.equal(typeof calls.asyncHandlers['did-deploy'], 'function');
  assert.equal(typeof calls.asyncHandlers['will-remove-mods'], 'function');
  // `will-remove-mods` also remembers HUD widget names of uninstalled mods, so the
  // one handler does both jobs (Vortex awaits this listener).
  // Vortex emits `did-install-mod` with `events.emit`, not `emitAndAwait`; an onAsync
  // listener for it makes Vortex show "Invalid event handler" after every install.
  assert.equal(typeof calls.events['did-install-mod'], 'function');
  assert.equal(calls.asyncHandlers['did-install-mod'], undefined);

  // Fire-and-forget, so it must not return a promise whose result anyone would await.
  assert.equal(calls.events['did-install-mod']('skyrim', 'archive-1'), undefined);
  assert.equal(calls.events['did-install-mod']('fallout76', 'archive-1'), undefined);

  // emitAndAwait only waits for what the listener returns, so the rescue handler
  // has to hand back a promise: registration alone does not make it awaited.
  const handling = calls.asyncHandlers['will-remove-mods']('skyrim', [], { willBeReplaced: true });
  assert.equal(typeof handling.then, 'function', 'returns a promise for Vortex to await');
  await handling;

  assert.equal(calls.stateChanges.length, 1);
  assert.deepEqual(calls.stateChanges[0].keyPath, ['persistent', 'profiles']);
});

test('the registered installer runs with the extension API attached', async () => {
  const { context, calls } = makeContext();
  main(context);

  // A container-only archive: nothing has to touch the file system, so this checks
  // the wiring (API passed through) rather than the install logic.
  const result = await calls.installers[0][3](['Mod.ba2'], undefined, 'fallout76',
    undefined, undefined, undefined, undefined, undefined);

  assert.deepEqual(result.instructions,
    [{ type: 'attribute', key: 'ba2archives', value: ['Mod.ba2'] },
      { type: 'copy', source: 'Mod.ba2', destination: 'Mod.ba2' }]);
});

test('game activation failures do not surface as unhandled rejections', async () => {
  const { context, calls } = makeContext();
  main(context);
  calls.once();

  // The startup activation and the `gamemode-activated` listener both run through
  // the same guarded path now, so a failure inside activation is logged and the
  // promise resolves instead of being dropped by the sync event wrapper.
  const result = await calls.events['gamemode-activated']('fallout76');
  assert.equal(await result, undefined);
});
