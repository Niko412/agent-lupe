import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sidebarCommand, validateDetailMessage, validateSidebarMessage } from '../../src/core/webviewMessages.ts';

test('accepts open with a key', () => {
  assert.deepEqual(validateSidebarMessage({ type: 'open', key: 'local|s1' }), { type: 'open', key: 'local|s1' });
});

test('accepts each machine message', () => {
  for (const type of ['connect', 'disconnect', 'remove'] as const) {
    assert.deepEqual(validateSidebarMessage({ type, machineId: 'ssh:ci@box' }), { type, machineId: 'ssh:ci@box' });
  }
});

test('accepts each project message', () => {
  for (const type of ['watch', 'unwatch', 'removeProject'] as const) {
    const m = { type, machineId: 'local', path: 'C:\\Users\\A B\\repo' };
    assert.deepEqual(validateSidebarMessage(m), m);
  }
});

test('accepts ready, which asks for the current view', () => {
  assert.deepEqual(validateSidebarMessage({ type: 'ready' }), { type: 'ready' });
});

test('keeps only the known fields', () => {
  assert.deepEqual(validateSidebarMessage({ type: 'connect', machineId: 'local', extra: '<b>' }), {
    type: 'connect',
    machineId: 'local',
  });
});

test('rejects anything that is not an object', () => {
  for (const m of [null, undefined, 'open', 42, true, ['open']]) assert.equal(validateSidebarMessage(m), null);
});

test('rejects unknown types', () => {
  for (const type of ['eval', 'openSettings', '', 'OPEN', 'toString', '__proto__', 7]) {
    assert.equal(validateSidebarMessage({ type, key: 'local|s1', machineId: 'local', path: '/x' }), null);
  }
});

test('rejects missing fields', () => {
  assert.equal(validateSidebarMessage({ type: 'open' }), null);
  assert.equal(validateSidebarMessage({ type: 'connect' }), null);
  assert.equal(validateSidebarMessage({ type: 'watch', machineId: 'local' }), null);
  assert.equal(validateSidebarMessage({ type: 'unwatch', path: '/x' }), null);
  assert.equal(validateSidebarMessage({ key: 'local|s1' }), null);
});

test('rejects non-string and empty values', () => {
  assert.equal(validateSidebarMessage({ type: 'open', key: 5 }), null);
  assert.equal(validateSidebarMessage({ type: 'open', key: { toString: () => 'x' } }), null);
  assert.equal(validateSidebarMessage({ type: 'open', key: '' }), null);
  assert.equal(validateSidebarMessage({ type: 'disconnect', machineId: ['local'] }), null);
  assert.equal(validateSidebarMessage({ type: 'removeProject', machineId: 'local', path: null }), null);
  assert.equal(validateSidebarMessage({ type: 'watch', machineId: 'local', path: '' }), null);
});

test('rejects keys and machine ids over 512 characters', () => {
  assert.notEqual(validateSidebarMessage({ type: 'open', key: 'k'.repeat(512) }), null);
  assert.equal(validateSidebarMessage({ type: 'open', key: 'k'.repeat(513) }), null);
  assert.equal(validateSidebarMessage({ type: 'remove', machineId: 'm'.repeat(513) }), null);
  assert.equal(validateSidebarMessage({ type: 'watch', machineId: 'm'.repeat(513), path: '/x' }), null);
});

test('rejects paths over 4096 characters', () => {
  assert.notEqual(validateSidebarMessage({ type: 'watch', machineId: 'local', path: 'p'.repeat(4096) }), null);
  assert.equal(validateSidebarMessage({ type: 'watch', machineId: 'local', path: 'p'.repeat(4097) }), null);
});

test('each message runs the command its row menu runs, with the same argument', () => {
  const p = { machineId: 'ssh:ci@box', path: '/home/ci/repo' };
  assert.deepEqual(sidebarCommand({ type: 'open', key: 'local|s1' }), ['agentLupe.openSession', 'local|s1']);
  assert.deepEqual(sidebarCommand({ type: 'connect', machineId: 'ssh:box' }), ['agentLupe.connect', { machineId: 'ssh:box' }]);
  assert.deepEqual(sidebarCommand({ type: 'disconnect', machineId: 'local' }), ['agentLupe.disconnect', { machineId: 'local' }]);
  assert.deepEqual(sidebarCommand({ type: 'remove', machineId: 'ssh:box' }), ['agentLupe.remove', { machineId: 'ssh:box' }]);
  assert.deepEqual(sidebarCommand({ type: 'watch', ...p }), ['agentLupe.watch', p]);
  assert.deepEqual(sidebarCommand({ type: 'unwatch', ...p }), ['agentLupe.unwatch', p]);
  assert.deepEqual(sidebarCommand({ type: 'removeProject', ...p }), ['agentLupe.remove', p]);
});

test('the detail page may send only ready', () => {
  assert.deepEqual(validateDetailMessage({ type: 'ready' }), { type: 'ready' });
  assert.deepEqual(validateDetailMessage({ type: 'ready', extra: '<b>' }), { type: 'ready' });
  for (const m of [null, undefined, 'ready', ['ready'], {}, { type: 'open', key: 'local|s1' }, { type: 'connect', machineId: 'local' }, { type: 7 }]) {
    assert.equal(validateDetailMessage(m), null, JSON.stringify(m));
  }
});
