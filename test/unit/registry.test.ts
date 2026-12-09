import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Registry } from '../../src/core/registry.ts';
import type { Memento } from '../../src/core/registry.ts';

function store(): Memento {
  const m = new Map<string, unknown>();
  return {
    get: <T>(k: string, fallback: T): T => (m.has(k) ? (m.get(k) as T) : fallback),
    update: (k, v) => (m.set(k, v), Promise.resolve()),
  };
}
const EMPTY = { sshConfig: [], recent: [], added: [] };

test('local starts connected, others disconnected', () => {
  const r = new Registry(store());
  r.setDiscovered({ ...EMPTY, sshConfig: ['ubuntu-ci-2'] });
  const ms = r.machines();
  assert.deepEqual(ms.map((m) => [m.id, m.kind, m.connected]), [
    ['local', 'local', true],
    ['ssh:ubuntu-ci-2', 'ssh-config', false],
  ]);
  assert.equal(ms[0]?.target, undefined);
  assert.equal(ms[1]?.target, 'ubuntu-ci-2');
});

test('machines are sorted by label after local', () => {
  const r = new Registry(store());
  r.setDiscovered({ ...EMPTY, sshConfig: ['zed', 'Alpha', 'mid'] });
  assert.deepEqual(r.machines().map((m) => m.label), ['this PC', 'Alpha', 'mid', 'zed']);
});

test('connect persists across a new Registry on the same store', () => {
  const s = store();
  const d = { ...EMPTY, sshConfig: ['box'] };
  const a = new Registry(s);
  a.setDiscovered(d);
  a.connect('ssh:box');
  a.disconnect('local');
  const b = new Registry(s);
  b.setDiscovered(d);
  assert.deepEqual(b.machines().map((m) => [m.id, m.connected]), [['local', false], ['ssh:box', true]]);
});

test('same host from config and recent is one machine, keeping the user', () => {
  const r = new Registry(store());
  r.setDiscovered({
    sshConfig: ['ubuntu-ci-2'],
    recent: [{ host: 'ci@ubuntu-ci-2', path: '/home/ci/a' }],
    added: [],
  });
  const remote = r.machines().filter((m) => m.id !== 'local');
  assert.equal(remote.length, 1);
  assert.equal(remote[0]?.id, 'ssh:ubuntu-ci-2');
  assert.equal(remote[0]?.target, 'ci@ubuntu-ci-2');
  assert.equal(remote[0]?.label, 'ubuntu-ci-2');
  assert.equal(remote[0]?.kind, 'ssh-config');
});

test('the id stays the same whichever sources found the host', () => {
  const a = new Registry(store());
  a.setDiscovered({ ...EMPTY, sshConfig: ['box'] });
  const b = new Registry(store());
  b.setDiscovered({ ...EMPTY, recent: [{ host: 'me@BOX', path: '/x' }] });
  assert.equal(a.machines()[1]?.id, b.machines()[1]?.id);
  assert.equal(b.machines()[1]?.kind, 'recent');
});

test('an added machine wins the target and kind, and keeps its label', () => {
  const r = new Registry(store());
  r.setDiscovered({
    sshConfig: ['box'],
    recent: [{ host: 'other@box', path: '/x' }],
    added: [{ target: 'me@box', label: 'My box' }],
  });
  const m = r.machines()[1];
  assert.deepEqual([m?.kind, m?.target, m?.label], ['added', 'me@box', 'My box']);
});

test('an invalid target is never listed', () => {
  const r = new Registry(store());
  r.setDiscovered({ sshConfig: ['a b'], recent: [{ host: '-oX=1', path: '/' }], added: [{ target: 'a;b' }] });
  assert.equal(r.machines().length, 1);
});

test('unwatch excludes slug', () => {
  const r = new Registry(store());
  r.unwatch('local', 'C:\\Users\\A B\\repo');
  assert.ok(r.excludedSlugs('local').has('C--Users-A-B-repo'));
  assert.equal(r.excludedSlugs('ssh:box').size, 0);
  r.watch('local', 'C:\\Users\\A B\\repo');
  assert.equal(r.excludedSlugs('local').size, 0);
});

test('an unwatched project stays listed', () => {
  const r = new Registry(store());
  r.unwatch('local', '/p/quiet');
  const ps = r.projects('local', ['/p/active']);
  assert.deepEqual(ps, [
    { machineId: 'local', path: '/p/active', watched: true, added: false },
    { machineId: 'local', path: '/p/quiet', watched: false, added: false },
  ]);
});

test('added projects are listed, flagged, persisted and removable', () => {
  const s = store();
  const a = new Registry(s);
  a.addProject('local', '/p/hand');
  a.addProject('local', '/p/hand');
  const b = new Registry(s);
  assert.deepEqual(b.projects('local', ['/p/hand']), [
    { machineId: 'local', path: '/p/hand', watched: true, added: true },
  ]);
  b.removeProject('local', '/p/hand');
  assert.deepEqual(b.projects('local', []), []);
});

test('recent folders are not tree rows', () => {
  const r = new Registry(store());
  r.setDiscovered({
    sshConfig: ['box'],
    recent: [
      { host: 'me@box', path: '/a' },
      { host: 'box', path: '/b' },
      { host: 'box', path: '/a' },
      { host: 'elsewhere', path: '/c' },
    ],
    added: [],
  });
  assert.deepEqual(r.projects('ssh:box', []), []);
  assert.deepEqual(r.recentFolders('ssh:box'), ['/a', '/b']);
  assert.deepEqual(r.recentFolders('local'), []);
});

test('onDidChange fires on changes and stops after unsubscribe', () => {
  const r = new Registry(store());
  let n = 0;
  const off = r.onDidChange(() => n++);
  r.connect('ssh:box');
  r.unwatch('local', '/p');
  assert.equal(n, 2);
  off();
  r.watch('local', '/p');
  assert.equal(n, 2);
});
