import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStatusFile } from '../../src/core/status.ts';

const good = JSON.stringify({ pid: 42, sessionId: 's1', cwd: '/w/app', name: 'Fix it', status: 'Waiting', statusUpdatedAt: 5 });

test('parseStatusFile reads the fields and lower-cases the status', () => {
  assert.deepEqual(parseStatusFile('42.json', good, true), {
    pid: 42, sessionId: 's1', cwd: '/w/app', name: 'Fix it', status: 'waiting', statusUpdatedAt: 5, alive: true,
  });
});

test('parseStatusFile ignores names not matching ^\\d+\\.json$ and bad JSON', () => {
  assert.equal(parseStatusFile('42.key', good, true), null);
  assert.equal(parseStatusFile('x42.json', good, true), null);
  assert.equal(parseStatusFile('42.json.bak', good, true), null);
  assert.equal(parseStatusFile('42.json', '{nope', true), null);
  assert.equal(parseStatusFile('42.json', '[]', true), null);
  assert.equal(parseStatusFile('42.json', '{"pid":42}', true), null);
});

test('parseStatusFile takes the pid from the file name when the JSON has none, and keeps alive', () => {
  const r = parseStatusFile('7.json', '{"sessionId":"s2"}', false)!;
  assert.equal(r.pid, 7);
  assert.equal(r.alive, false);
  assert.equal(r.status, '');
  assert.equal(r.name, undefined);
});
