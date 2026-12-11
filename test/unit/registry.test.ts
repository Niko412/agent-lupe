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
  assert.equal(remote[0]?.id, 'ssh:ci@ubuntu-ci-2');
  assert.equal(remote[0]?.target, 'ci@ubuntu-ci-2');
  assert.equal(remote[0]?.label, 'ubuntu-ci-2');
  assert.equal(remote[0]?.kind, 'ssh-config');
});

test('ids are stable: the same input gives the same ids, user-less is ssh:<host>, with user ssh:<user>@<host>', () => {
  const d = { ...EMPTY, sshConfig: ['box'], recent: [{ host: 'me@BOX', path: '/x' }] };
  const ids = (): string[] => {
    const r = new Registry(store());
    r.setDiscovered(d);
    return r.machines().map((m) => m.id);
  };
  assert.deepEqual(ids(), ids());
  const bare = new Registry(store());
  bare.setDiscovered({ ...EMPTY, sshConfig: ['Box'] });
  assert.equal(bare.machines()[1]?.id, 'ssh:box');
});

test('two users on one host are two machines', () => {
  const r = new Registry(store());
  r.setDiscovered({
    ...EMPTY,
    recent: [{ host: 'ci@h', path: '/a' }, { host: 'root@h', path: '/b' }],
  });
  const remote = r.machines().slice(1);
  assert.deepEqual(remote.map((m) => [m.id, m.target, m.label]), [
    ['ssh:ci@h', 'ci@h', 'ci@h'],
    ['ssh:root@h', 'root@h', 'root@h'],
  ]);
  assert.deepEqual(r.recentFolders('ssh:ci@h'), ['/a']);
  assert.deepEqual(r.recentFolders('ssh:root@h'), ['/b']);
  r.connect('ssh:root@h');
  assert.deepEqual(r.machines().slice(1).map((m) => m.connected), [false, true]);
});

test('a user-less entry next to two user entries stays its own machine', () => {
  const r = new Registry(store());
  r.setDiscovered({ ...EMPTY, sshConfig: ['h'], recent: [{ host: 'ci@h', path: '/a' }, { host: 'root@h', path: '/b' }] });
  assert.deepEqual(r.machines().slice(1).map((m) => m.id).sort(), ['ssh:ci@h', 'ssh:h', 'ssh:root@h']);
});

test('a user-less entry merges into a single user entry and takes its id and recent folders', () => {
  const r = new Registry(store());
  r.setDiscovered({
    ...EMPTY,
    sshConfig: ['h'],
    recent: [{ host: 'ci@h', path: '/a' }, { host: 'h', path: '/b' }],
  });
  const remote = r.machines().slice(1);
  assert.equal(remote.length, 1);
  assert.deepEqual([remote[0]?.id, remote[0]?.target], ['ssh:ci@h', 'ci@h']);
  assert.deepEqual(r.recentFolders('ssh:ci@h'), ['/a', '/b']);
});

test('an added machine wins the target and kind, and keeps its label', () => {
  const r = new Registry(store());
  r.setDiscovered({
    sshConfig: ['box'],
    recent: [{ host: 'me@box', path: '/x' }],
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

test('removeProject drops the added mark only, never sets unwatched', () => {
  const r = new Registry(store());
  r.addProject('local', '/p/hand');
  r.removeProject('local', '/p/hand');
  assert.equal(r.excludedSlugs('local').size, 0);
  assert.deepEqual(r.projects('local', ['/p/hand']), [
    { machineId: 'local', path: '/p/hand', watched: true, added: false },
  ]);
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
  assert.deepEqual(r.projects('ssh:me@box', []), []);
  assert.deepEqual(r.recentFolders('ssh:me@box'), ['/a', '/b']);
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

test('checkStore picks up what another window changed in the shared store', () => {
  // Two windows: one store (VS Code's globalState), one Registry each.
  const s = store();
  const d = { ...EMPTY, sshConfig: ['ubuntu-ci-2'] };
  const here = new Registry(s);
  const there = new Registry(s);
  here.setDiscovered(d);
  there.setDiscovered(d);
  let n = 0;
  here.onDidChange(() => n++);

  here.checkStore();
  assert.equal(n, 0, 'nothing changed yet');

  there.connect('ssh:ubuntu-ci-2');
  here.checkStore();
  assert.equal(n, 1);
  assert.equal(here.machines().find((m) => m.id === 'ssh:ubuntu-ci-2')?.connected, true);
  here.checkStore();
  assert.equal(n, 1, 'one change is announced once');

  there.unwatch('ssh:ubuntu-ci-2', '/home/ci/x');
  here.checkStore();
  assert.equal(n, 2, 'watch marks are shared too');
  there.addProject('ssh:ubuntu-ci-2', '/home/ci/y');
  here.checkStore();
  assert.equal(n, 3, 'hand-added projects are shared too');
  there.disconnect('ssh:ubuntu-ci-2');
  here.checkStore();
  assert.equal(n, 4);
});

test('checkStore does not announce a change this window made itself again', () => {
  const r = new Registry(store());
  r.setDiscovered({ ...EMPTY, sshConfig: ['box'] });
  let n = 0;
  r.onDidChange(() => n++);
  r.connect('ssh:box');
  assert.equal(n, 1);
  r.checkStore();
  assert.equal(n, 1);
});
