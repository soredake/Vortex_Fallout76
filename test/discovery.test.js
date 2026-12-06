'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const {
  findGame,
  findExecutable,
  customIniFilename,
} = require(path.join(__dirname, '..', 'lib', 'discovery.js'));

const tempDirs = [];

test.after(() => {
  stub.restore();
  for (const dir of tempDirs) {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeGameDir(files) {
  const dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-discovery-'));
  tempDirs.push(dir);
  for (const file of files) {
    const target = path.join(dir, file);
    nodeFs.mkdirSync(path.dirname(target), { recursive: true });
    nodeFs.writeFileSync(target, '');
  }
  return dir;
}

function stubStorePath(gamePath) {
  stub.modules['vortex-api'].util.GameStoreHelper.findByAppId = async () => ({ gamePath });
}

test('findExecutable picks the Steam executable', () => {
  assert.equal(findExecutable(makeGameDir(['Fallout76.exe'])), 'Fallout76.exe');
});

test('findExecutable picks the Game Pass executable', () => {
  assert.equal(findExecutable(makeGameDir(['Project76_GamePass.exe'])), 'Project76_GamePass.exe');
});

test('findExecutable prefers Steam when both exist', () => {
  assert.equal(
    findExecutable(makeGameDir(['Fallout76.exe', 'Project76_GamePass.exe'])),
    'Fallout76.exe');
});

test('findExecutable falls back to the Steam name for a broken install', () => {
  assert.equal(findExecutable(makeGameDir([])), 'Fallout76.exe');
  assert.equal(findExecutable(undefined), 'Fallout76.exe');
});

test('customIniFilename follows the detected game executable', () => {
  assert.equal(customIniFilename(makeGameDir(['Fallout76.exe'])), 'Fallout76Custom.ini');
  assert.equal(customIniFilename(makeGameDir(['Project76_GamePass.exe'])), 'Project76Custom.ini');
  assert.equal(customIniFilename(undefined), 'Fallout76Custom.ini');
});

test('findGame returns the store path when that folder holds Data', async () => {
  const dir = makeGameDir(['Data/readme.txt']);
  stubStorePath(dir);

  assert.equal(await findGame(), dir);
});

test('findGame descends into Content for a Game Pass style install', async () => {
  // Game Pass installs keep the game files one level down; mods deploy to
  // <game path>/Data, so the folder holding Data is the one Vortex needs.
  const dir = makeGameDir(['Content/Data/readme.txt', 'Content/Project76_GamePass.exe']);
  stubStorePath(dir);

  assert.equal(await findGame(), path.join(dir, 'Content'));
});

test('findGame keeps the store path when no Data folder exists', async () => {
  const dir = makeGameDir([]);
  stubStorePath(dir);

  assert.equal(await findGame(), dir);
});

test('findGame reads the Bethesda.net registry value', async () => {
  stub.modules['vortex-api'].util.GameStoreHelper.findByAppId = async () => {
    throw new Error('not in any store');
  };
  stub.modules['winapi-bindings'].RegGetValue = () => ({ value: 'C:/Bethesda/Fallout76' });

  assert.equal(await findGame(), 'C:/Bethesda/Fallout76');
});

test('findGame accepts a bare registry value as well as the { value } shape', async () => {
  stub.modules['winapi-bindings'].RegGetValue = () => 'C:/Bethesda/Fallout76';

  assert.equal(await findGame(), 'C:/Bethesda/Fallout76');
});

test('findGame rejects with a useful message when there is no install anywhere', async () => {
  stub.modules['winapi-bindings'].RegGetValue = () => undefined;

  // The old fallback returned `instPath.value`, an undeclared variable, so users
  // got a ReferenceError. A plain Error with discovery context is the contract.
  await assert.rejects(findGame(), (err) => {
    assert.equal(err.name, 'Error');
    assert.match(err.message, /Bethesda\.net/);
    assert.match(err.message, /not found|was not found/i);
    return true;
  });
});
