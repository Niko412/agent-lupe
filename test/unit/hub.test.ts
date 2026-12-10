import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionHub, startsAtActivation } from '../../src/extension/hub.ts';
import type { Settings, SourceHandle } from '../../src/extension/hub.ts';
import { Registry } from '../../src/core/registry.ts';
import type { Machine, Memento } from '../../src/core/registry.ts';
import type { SourceEvents } from '../../src/node/local.ts';
import type { Alert } from '../../src/core/alerts.ts';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const MIN = 60_000;

function memento(init: Record<string, unknown> = {}): Memento {
  const m = new Map<string, unknown>(Object.entries(init));
  return {
    get: <T>(k: string, fb: T): T => (m.has(k) ? (m.get(k) as T) : fb),
    update: (k: string, v: unknown) => {
      m.set(k, v);
      return Promise.resolve();
    },
  };
}

interface Fake extends SourceHandle {
  machine: Machine;
  events: SourceEvents;
  excluded: string[];
  started: boolean;
  stopped: boolean;
}

function setup(o: { connected?: string[]; settings?: Partial<Settings>; paused?: boolean } = {}) {
  const registry = new Registry(memento({ 'agentLupe.connected': o.connected ?? ['local'] }));
  registry.setDiscovered({ sshConfig: ['box'], recent: [], added: [] });
  const sources: Fake[] = [];
  let now = NOW;
  const alerts: Alert[] = [];
  const settings: Settings = {
    windowMinutes: 60,
    busySeconds: 30,
    noResultSeconds: 30,
    showLocal: true,
    notify: 'waiting',
    ...o.settings,
  };
  const hub = new SessionHub({
    registry,
    settings: () => settings,
    sourceFactory: (machine, events) => {
      const f: Fake = {
        machine,
        events,
        excluded: [...registry.excludedSlugs(machine.id)],
        started: false,
        stopped: false,
        start() {
          f.started = true;
        },
        stop() {
          f.stopped = true;
        },
      };
      sources.push(f);
      return f;
    },
    now: () => now,
    onAlert: (a) => alerts.push(a),
    coalesceMs: 20,
    ...(o.paused === true ? { paused: true } : {}),
  });
  const live = (id: string): Fake => {
    const f = sources.filter((s) => s.machine.id === id && !s.stopped).at(-1);
    assert.ok(f, `no live source for ${id}`);
    return f;
  };
  return { registry, hub, sources, live, alerts, setNow: (t: number) => (now = t) };
}

const line = (o: Record<string, unknown>): string => JSON.stringify(o);
const said = (sid: string, cwd: string, at: number, text: string, uuid = `u${at}`): string =>
  line({
    type: 'assistant',
    timestamp: new Date(at).toISOString(),
    sessionId: sid,
    cwd,
    uuid,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  });
const log = (slug: string, sid: string): string => `/home/u/.claude/projects/${slug}/${sid}.jsonl`;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test('agentLupe.startWith: everything starts with VS Code unless it says sidebarOpen', () => {
  assert.equal(startsAtActivation(undefined), true);
  assert.equal(startsAtActivation('vscodeStart'), true);
  assert.equal(startsAtActivation('somethingElse'), true);
  assert.equal(startsAtActivation('sidebarOpen'), false);
});

test('a paused hub starts no source until start(), then starts each once', () => {
  const { hub, registry, sources } = setup({ connected: ['local', 'ssh:box'], paused: true });
  registry.disconnect('ssh:box');
  registry.connect('ssh:box');
  hub.sync();
  hub.refresh();
  assert.equal(sources.length, 0, 'nothing is read before start');
  hub.start();
  hub.start();
  assert.deepEqual(
    sources.map((s) => [s.machine.id, s.started]),
    [
      ['local', true],
      ['ssh:box', true],
    ],
  );
  hub.dispose();
});

test('sessions group by machine and project', () => {
  const { hub, live } = setup({ connected: ['local', 'ssh:box'] });
  const local = live('local');
  local.events.state({ kind: 'connected' });
  local.events.line(log('-repo-a', 's1'), said('s1', '/repo/a', NOW - 5_000, 'one'));
  local.events.line(log('-repo-a', 's2'), said('s2', '/repo/a', NOW - 6_000, 'two'));
  local.events.line(log('-repo-b', 's3'), said('s3', '/repo/b', NOW - 7_000, 'three'));
  const box = live('ssh:box');
  box.events.state({ kind: 'connected' });
  box.events.clock(NOW);
  box.events.line(log('-srv', 's4'), said('s4', '/srv', NOW - 8_000, 'four'));

  const v = hub.sidebar();
  const shape = v.machines.map((m) => ({
    id: m.machine.id,
    note: m.note,
    projects: m.projects.map((p) => [p.project.path, p.sessions.map((s) => s.key)]),
  }));
  assert.deepEqual(shape, [
    {
      id: 'local',
      note: 'local',
      projects: [
        ['/repo/a', ['local|s1', 'local|s2']],
        ['/repo/b', ['local|s3']],
      ],
    },
    { id: 'ssh:box', note: 'ssh box', projects: [['/srv', ['ssh:box|s4']]] },
  ]);
  assert.match(v.summary, /^4 sessions active in the last hour/);
  assert.equal(hub.detail('ssh:box|s4')?.events[0]?.text, 'four');
  assert.equal(hub.detail('ssh:box|nope'), undefined);
  hub.dispose();
});

test('subagent lines join their parent session and a reset file is rebuilt without duplicates', () => {
  const { hub, live } = setup();
  const ev = live('local').events;
  const main = log('-repo', 's1');
  const sub = '/home/u/.claude/projects/-repo/s1/subagents/agent-a1.jsonl';
  ev.line(main, said('s1', '/repo', NOW - 9_000, 'parent', 'p1'));
  ev.line(sub, said('s1', '/repo', NOW - 8_000, 'child', 'c1'));
  assert.deepEqual(
    hub.detail('local|s1')?.events.map((e) => [e.text, e.agent ?? '']),
    [
      ['child', 'agent-a1'],
      ['parent', ''],
    ],
  );
  ev.reset(main);
  ev.line(main, said('s1', '/repo', NOW - 9_000, 'parent', 'p1'));
  ev.line(main, said('s1', '/repo', NOW - 7_000, 'later', 'p2'));
  assert.deepEqual(
    hub.detail('local|s1')?.events.map((e) => e.text),
    ['later', 'child', 'parent'],
  );
  ev.statusGone(4242); // a pid the hub never saw
  hub.dispose();
});

test('disconnect stops the machine\'s source and empties it', () => {
  const { hub, registry, live, sources } = setup({ connected: ['local', 'ssh:box'] });
  const box = live('ssh:box');
  box.events.state({ kind: 'connected' });
  box.events.clock(NOW);
  box.events.line(log('-srv', 's4'), said('s4', '/srv', NOW - 8_000, 'four'));
  registry.disconnect('ssh:box');
  assert.equal(box.stopped, true);
  assert.equal(sources.filter((s) => s.machine.id === 'ssh:box' && !s.stopped).length, 0);
  const m = hub.sidebar().machines.find((x) => x.machine.id === 'ssh:box');
  assert.deepEqual(m?.projects, []);
  assert.equal(m?.note, 'disconnected · from your SSH config');
  assert.equal(hub.detail('ssh:box|s4'), undefined);
  // late events from the stopped source are ignored
  box.events.line(log('-srv', 's5'), said('s5', '/srv', NOW - 1_000, 'late'));
  assert.equal(hub.detail('ssh:box|s5'), undefined);
  hub.dispose();
});

test('unwatch restarts the source with the slug excluded', () => {
  const { hub, registry, live } = setup();
  const first = live('local');
  first.events.line(log('C--Users-A-B-repo', 's1'), said('s1', 'C:\\Users\\A B\\repo', NOW - 5_000, 'one'));
  first.events.line(log('-other', 's2'), said('s2', '/other', NOW - 5_000, 'two'));
  registry.unwatch('local', 'C:\\Users\\A B\\repo');
  assert.equal(first.stopped, true);
  const second = live('local');
  assert.notEqual(second, first);
  assert.equal(second.started, true);
  assert.deepEqual(second.excluded, ['C--Users-A-B-repo']);
  const projects = hub.sidebar().machines[0]!.projects;
  const unwatched = projects.find((p) => p.project.path === 'C:\\Users\\A B\\repo');
  assert.equal(unwatched?.project.watched, false);
  assert.deepEqual(unwatched?.sessions, []);
  registry.watch('local', 'C:\\Users\\A B\\repo');
  assert.deepEqual(live('local').excluded, []);
  hub.dispose();
});

test('coalesces bursts into one change', async () => {
  const { hub, live } = setup();
  let changes = 0;
  const sub = hub.onDidChange(() => changes++);
  const ev = live('local').events;
  for (let i = 0; i < 50; i++) ev.line(log('-repo', 's1'), said('s1', '/repo', NOW - 5_000 + i, `m${i}`));
  await wait(60);
  assert.equal(changes, 1);
  ev.line(log('-repo', 's1'), said('s1', '/repo', NOW - 1_000, 'again'));
  await wait(60);
  assert.equal(changes, 2);
  sub.dispose();
  ev.line(log('-repo', 's1'), said('s1', '/repo', NOW - 500, 'after dispose'));
  await wait(60);
  assert.equal(changes, 2);
  hub.dispose();
});

test('drops sessions outside the window', () => {
  const { hub, live, setNow } = setup();
  const ev = live('local').events;
  ev.line(log('-repo', 'old'), said('old', '/repo', NOW - 61 * MIN, 'old'));
  ev.line(log('-repo', 'new'), said('new', '/repo', NOW - 1 * MIN, 'new'));
  ev.status({ pid: 7, sessionId: 'quiet', cwd: '/repo', status: 'idle', alive: true });
  const keys = (): string[] => hub.sidebar().machines[0]!.projects.flatMap((p) => p.sessions.map((s) => s.key));
  assert.deepEqual(keys().sort(), ['local|new', 'local|quiet']);
  assert.equal(hub.detail('local|old'), undefined);
  setNow(NOW + 60 * MIN);
  assert.deepEqual(keys(), ['local|quiet']);
  ev.statusGone(7);
  assert.deepEqual(keys(), []);
  hub.dispose();
});

test('remote ages use the remote clock', () => {
  const { hub, live } = setup({ connected: ['local', 'ssh:box'] });
  const box = live('ssh:box');
  const remoteNow = NOW - 10 * MIN; // the remote clock runs ten minutes behind
  box.events.clock(remoteNow);
  box.events.line(log('-srv', 's1'), said('s1', '/srv', remoteNow - 5_000, 'hi'));
  const row = hub.sidebar().machines.find((m) => m.machine.id === 'ssh:box')!.projects[0]!.sessions[0]!;
  assert.equal(row.age, '5s');
  assert.equal(row.state, 'busy');
  hub.dispose();
});

test('a machine note shows the reason, with or without a retry', () => {
  const { hub, live } = setup({ connected: ['local', 'ssh:box'] });
  const box = live('ssh:box');
  const note = (): [string, string] => {
    const m = hub.sidebar().machines.find((x) => x.machine.id === 'ssh:box')!;
    return [m.note, m.noteKind];
  };
  box.events.state({ kind: 'unreachable', reason: 'timed out', retryInSec: 30 });
  assert.deepEqual(note(), ['unreachable · timed out, retrying in 30 s', 'error']);
  box.events.state({ kind: 'unreachable', reason: 'invalid ssh target' });
  assert.deepEqual(note(), ['unreachable · invalid ssh target', 'error']);
  hub.dispose();
});

test('a session entering waiting for you raises one alert', async () => {
  const { hub, live, alerts } = setup();
  const ev = live('local').events;
  ev.line(log('-repo', 's1'), said('s1', '/repo', NOW - 5_000, 'one'));
  await wait(60);
  assert.deepEqual(alerts, []);
  ev.status({ pid: 7, sessionId: 's1', cwd: '/repo', name: 'Release', status: 'waiting', alive: true });
  await wait(60);
  assert.deepEqual(alerts, [
    { keys: ['local|s1'], message: 'Agent Lupe: Release on this PC is waiting for you', detail: '' },
  ]);
  hub.dispose();
});

test('unwatching another project does not announce a session that is still waiting', async () => {
  const { hub, registry, live, alerts } = setup();
  const waitingStatus = { pid: 7, sessionId: 's1', cwd: '/repo/a', name: 'Release', status: 'waiting', alive: true };
  const feed = (ev: SourceEvents): void => {
    ev.state({ kind: 'connected' });
    ev.status(waitingStatus);
    ev.line(log('-repo-a', 's1'), said('s1', '/repo/a', NOW - 5_000, 'one', 'a1'));
    ev.line(log('-repo-b', 's2'), said('s2', '/repo/b', NOW - 5_000, 'two', 'b1'));
  };
  feed(live('local').events);
  await wait(60);
  assert.equal(alerts.length, 1);

  registry.unwatch('local', '/repo/b');
  await wait(60);
  feed(live('local').events); // the restarted source sends the tail and the status again
  await wait(60);
  assert.equal(alerts.length, 1);
  assert.deepEqual(hub.detail('local|s1')?.events.map((e) => e.text), ['one']);

  // a real leave and re-enter is still announced
  live('local').events.status({ ...waitingStatus, status: 'busy' });
  await wait(60);
  live('local').events.status(waitingStatus);
  await wait(60);
  assert.equal(alerts.length, 2);
  hub.dispose();
});

test('after a restart, a status the new source never reports again is dropped after a minute', () => {
  const { hub, registry, live, setNow } = setup();
  live('local').events.status({ pid: 7, sessionId: 'quiet', cwd: '/repo', status: 'idle', alive: true });
  registry.unwatch('local', '/elsewhere');
  const keys = (): string[] => hub.sidebar().machines[0]!.projects.flatMap((p) => p.sessions.map((s) => s.key));
  assert.deepEqual(keys(), ['local|quiet']);
  setNow(NOW + 59_000);
  assert.deepEqual(keys(), ['local|quiet']);
  setNow(NOW + 60_000);
  assert.deepEqual(keys(), []);
  hub.dispose();
});

test('a waiting session with a pending call names the tool and the command', async () => {
  const { hub, live, alerts } = setup();
  const ev = live('local').events;
  ev.line(
    log('-repo', 's1'),
    line({
      type: 'assistant',
      timestamp: new Date(NOW - 5_000).toISOString(),
      sessionId: 's1',
      cwd: '/repo',
      uuid: 't1',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm  publish' } }] },
    }),
  );
  ev.status({ pid: 7, sessionId: 's1', cwd: '/repo', name: 'Release', status: 'waiting', alive: true });
  await wait(60);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.message, 'Agent Lupe: Release on this PC is waiting for you · Bash · npm publish');
  hub.dispose();
});

test('dispose stops every source and cancels a pending change', async () => {
  const { hub, live, sources, alerts } = setup({ connected: ['local', 'ssh:box'] });
  let changes = 0;
  hub.onDidChange(() => changes++);
  live('ssh:box').events.status({ pid: 7, sessionId: 's1', cwd: '/srv', status: 'waiting', alive: true });
  live('local').events.line(log('-repo', 's2'), said('s2', '/repo', NOW - 1_000, 'hi'));
  hub.dispose();
  assert.equal(sources.length, 2);
  assert.ok(sources.every((s) => s.stopped));
  await wait(60);
  assert.equal(changes, 0);
  assert.deepEqual(alerts, []);
});

test('a pending call with no tool name gives just its text', async () => {
  const { hub, live, alerts } = setup();
  const ev = live('local').events;
  ev.line(
    log('-repo', 's1'),
    line({
      type: 'assistant',
      timestamp: new Date(NOW - 5_000).toISOString(),
      sessionId: 's1',
      cwd: '/repo',
      uuid: 't1',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'b1', name: '', input: { x: 1 } }] },
    }),
  );
  ev.status({ pid: 7, sessionId: 's1', cwd: '/repo', name: 'Release', status: 'waiting', alive: true });
  await wait(60);
  assert.equal(alerts[0]?.message, 'Agent Lupe: Release on this PC is waiting for you · {"x":1}');
  hub.dispose();
});
