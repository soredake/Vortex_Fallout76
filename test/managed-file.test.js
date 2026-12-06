'use strict';

const test = require('node:test');
const assert = require('node:assert');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { install } = require('./helpers/vortex-stub');

const stub = install();
const { withFileQueue, writeTextAtomically, TEMP_SUFFIX } =
  require(path.join(__dirname, '..', 'lib', 'managed-file.js'));
const tempRoot = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'fo76-managed-file-'));
test.after(() => {
  stub.restore();
  nodeFs.rmSync(tempRoot, { recursive: true, force: true });
});

const FILE = path.join(tempRoot, 'config.ini');
const FAILED_WRITE_FILE = path.join(tempRoot, 'failed', 'config.ini');

test('writeTextAtomically writes through a temp file and renames it into place', async () => {
  nodeFs.mkdirSync(path.dirname(FILE), { recursive: true });
  await writeTextAtomically(FILE, 'a=1\r\n');

  assert.equal(nodeFs.readFileSync(FILE, 'utf8'), 'a=1\r\n');
  assert.equal(nodeFs.existsSync(FILE + TEMP_SUFFIX), false);
});

test('writeTextAtomically cleans the temp file when the write fails', async () => {
  // A directory with the temp name makes the write fail without touching the target.
  nodeFs.mkdirSync(path.dirname(FAILED_WRITE_FILE), { recursive: true });
  nodeFs.mkdirSync(FAILED_WRITE_FILE + TEMP_SUFFIX, { recursive: true });

  await assert.rejects(() => writeTextAtomically(FAILED_WRITE_FILE, 'a=1\r\n'), /ENOENT|EISDIR|EACCES/);
  assert.equal(nodeFs.existsSync(FAILED_WRITE_FILE), false);
});

test('withFileQueue serializes tasks per file and runs them in order', async () => {
  const order = [];
  const task = (value) => async () => {
    order.push(`start ${value}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
    order.push(`end ${value}`);
    return value;
  };

  await Promise.all([
    withFileQueue(FILE, task(1)),
    withFileQueue(FILE, task(2)),
    withFileQueue(FILE, task(3)),
  ]);

  assert.deepEqual(order, [
    'start 1', 'end 1',
    'start 2', 'end 2',
    'start 3', 'end 3',
  ]);
});
