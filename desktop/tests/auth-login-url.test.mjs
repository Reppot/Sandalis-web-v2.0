import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

test('Discord login passes a serialized URL string to Electron loadURL', async () => {
  const main = await readFile(path.resolve(here, '../src/main.mjs'), 'utf8');
  const loginFlow = main.slice(main.indexOf('function openLogin'), main.indexOf('async function fileResponse'));

  assert.match(loginFlow, /auth\.loadURL\(loginUrl\.href\)/);
  assert.doesNotMatch(loginFlow, /auth\.loadURL\(loginUrl\)/);
});
