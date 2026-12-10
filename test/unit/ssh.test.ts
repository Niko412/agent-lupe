import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as realSpawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildCollector } from '../../src/node/collector.ts';
import { SshSource, classifySshError, shellMissing, sshArgs } from '../../src/node/ssh.ts';
import type { SourceEvents } from '../../src/node/local.ts';
import type { StatusRecord } from '../../src/core/status.ts';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const remoteDir = path.join(here, '..', '..', 'remote');
const fakeSsh = path.join(here, '..', 'fake-ssh.mjs');
const windows = process.platform === 'win32';
// The collector that runs on every CI OS: the PowerShell one on Windows, the POSIX one elsewhere.
const kind = windows ? 'windows' : 'posix';
const params = { windowMinutes: 60, tailBytes: 2_097_152, maxLineBytes: 4_194_304, intervalSec: 1, excludeSlugs: [] };
const collector = (o: 'posix' | 'windows'): string => buildCollector(o, params, remoteDir);

type Ev =
  | { t: 'line'; file: string; line: string }
  | { t: 'reset'; file: string }
  | { t: 'status'; rec: StatusRecord }
  | { t: 'gone'; pid: number }
  | { t: 'clock'; ms: number }
  | { t: 'state'; kind: string; reason?: string; retryInSec?: number };

function recorder(): { events: SourceEvents; log: Ev[]; waitFor(p: (e: Ev) => boolean, ms?: number): Promise<Ev> } {
  const log: Ev[] = [];
  const waiters: Array<() => void> = [];
  const push = (e: Ev): void => {
    log.push(e);
    for (const w of waiters.splice(0)) w();
  };
  const events: SourceEvents = {
    line: (file, line) => push({ t: 'line', file, line }),
    reset: (file) => push({ t: 'reset', file }),
    status: (rec) => push({ t: 'status', rec }),
    statusGone: (pid) => push({ t: 'gone', pid }),
    clock: (ms) => push({ t: 'clock', ms }),
    state: (s) => push({ t: 'state', ...s }),
  };
  return {
    events,
    log,
    async waitFor(p, ms = 60_000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const hit = log.find(p);
        if (hit !== undefined) return hit;
        assert.ok(Date.now() < deadline, `timed out waiting; saw ${JSON.stringify(log.map((e) => e.t))}`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 500);
          waiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    },
  };
}

/** spawn that starts the fake ssh under node, with HOME for the "remote" machine and a failure mode. */
function fakeSpawn(home: string, mode: string, seen?: ChildProcess[]): typeof realSpawn {
  return ((_cmd: string, args: string[], opts: object) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, FAKE_SSH_MODE: mode };
    delete env.CLAUDE_CONFIG_DIR;
    const c = realSpawn(process.execPath, [fakeSsh, ...args], { ...opts, env });
    seen?.push(c);
    return c;
  }) as unknown as typeof realSpawn;
}

function tmpHome(): string {
  const h = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lupe-ssh-')), 'home');
  fs.mkdirSync(h, { recursive: true });
  return h;
}

function source(rec: ReturnType<typeof recorder>, spawn: typeof realSpawn, extra: object = {}): SshSource {
  return new SshSource({
    target: 'dev-box',
    sshPath: 'ssh',
    collector,
    osHint: kind,
    events: rec.events,
    spawn,
    ...extra,
  });
}

test('sshArgs puts -- before the target', () => {
  assert.deepEqual(sshArgs('me@host', undefined, 'sh -s'), [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '--', 'me@host', 'sh -s',
  ]);
  assert.deepEqual(sshArgs('h', 'C:\\cfg', 'sh -s').slice(0, 2), ['-F', 'C:\\cfg']);
});

test('sshArgs rejects a target starting with - or with odd characters', () => {
  assert.throws(() => sshArgs('-oProxyCommand=x', undefined, 'sh -s'), /invalid ssh target/);
  assert.throws(() => sshArgs('a b', undefined, 'sh -s'), /invalid ssh target/);
  assert.throws(() => sshArgs('a;b', undefined, 'sh -s'), /invalid ssh target/);
  assert.doesNotThrow(() => sshArgs('[::1]', undefined, 'sh -s'));
});

test('classifySshError names the common failures', () => {
  assert.equal(classifySshError('x\nPermission denied (publickey).', 'h'), 'auth failed');
  assert.equal(classifySshError('Host key verification failed.', 'box'), 'host key not trusted: run "ssh box" once in a terminal');
  assert.equal(classifySshError('ssh: connect to host h port 22: Connection timed out', 'h'), 'timed out');
  assert.equal(classifySshError('ssh: Could not resolve hostname h: nope', 'h'), 'unknown host');
  assert.equal(classifySshError('first\n\nsomething odd\n\n', 'h'), 'something odd');
  assert.equal(classifySshError('x'.repeat(300), 'h').length, 120);
});

test('connects and streams lines through to SourceEvents', { timeout: 120_000 }, async () => {
  const home = tmpHome();
  const dir = path.join(home, '.claude', 'projects', 'proj-a');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 's1.jsonl'), '{"a":1}\n{"b":"привет"}\n');
  fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.claude', 'sessions', `${process.pid}.json`),
    JSON.stringify({ sessionId: 'sess-1', cwd: '/w', status: 'busy' }),
  );
  const rec = recorder();
  let detected: string | undefined;
  const s = source(rec, fakeSpawn(home, ''), { onOsDetected: (o: string) => (detected = o) });
  s.start();
  try {
    await rec.waitFor((e) => e.t === 'line' && e.line.includes('привет'));
    await rec.waitFor((e) => e.t === 'status');
    const lines = rec.log.filter((e) => e.t === 'line');
    assert.deepEqual(lines.map((e) => (e.t === 'line' ? e.line : '')), ['{"a":1}', '{"b":"привет"}']);
    assert.ok(lines[0]?.t === 'line' && lines[0].file.endsWith('s1.jsonl'));
    const states = rec.log.filter((e) => e.t === 'state').map((e) => (e.t === 'state' ? e.kind : ''));
    assert.deepEqual(states, ['connecting', 'connected']);
    assert.equal(detected, kind);
    const st = rec.log.find((e) => e.t === 'status');
    assert.ok(st?.t === 'status' && st.rec.sessionId === 'sess-1' && st.rec.alive);
  } finally {
    s.stop();
  }
});

test('a machine with no Claude folder is connected with no sessions', { timeout: 120_000 }, async () => {
  const rec = recorder();
  const s = source(rec, fakeSpawn(tmpHome(), ''));
  s.start();
  try {
    await rec.waitFor((e) => e.t === 'clock');
    assert.ok(rec.log.some((e) => e.t === 'state' && e.kind === 'connected'));
    assert.equal(rec.log.some((e) => e.t === 'state' && e.kind === 'unreachable'), false);
    assert.equal(rec.log.some((e) => e.t === 'line' || e.t === 'status'), false);
  } finally {
    s.stop();
  }
});

test('remote clock is forwarded', { timeout: 120_000 }, async () => {
  const rec = recorder();
  const s = source(rec, fakeSpawn(tmpHome(), ''));
  s.start();
  try {
    const c = await rec.waitFor((e) => e.t === 'clock');
    assert.ok(c.t === 'clock' && Math.abs(c.ms - Date.now()) < 60_000);
  } finally {
    s.stop();
  }
});

test('auth failure is reported as auth failed with retry in 5', async () => {
  const rec = recorder();
  const s = source(rec, fakeSpawn(tmpHome(), 'auth'));
  s.start();
  try {
    const e = await rec.waitFor((x) => x.t === 'state' && x.kind === 'unreachable', 30_000);
    assert.ok(e.t === 'state' && e.reason === 'auth failed' && e.retryInSec === 5);
  } finally {
    s.stop();
  }
});

test('host key and timeout failures give their reasons', async () => {
  for (const [mode, reason] of [
    ['hostkey', 'host key not trusted: run "ssh dev-box" once in a terminal'],
    ['timeout', 'timed out'],
  ] as const) {
    const rec = recorder();
    const s = source(rec, fakeSpawn(tmpHome(), mode));
    s.start();
    try {
      const e = await rec.waitFor((x) => x.t === 'state' && x.kind === 'unreachable', 30_000);
      assert.ok(e.t === 'state' && e.reason === reason);
    } finally {
      s.stop();
    }
  }
});

/** A child process that does nothing until the test makes it exit. */
function inertChild(): ChildProcess & { killed2: boolean; finish(code: number, err?: string): void } {
  const c = new EventEmitter() as unknown as ChildProcess & { killed2: boolean; finish(code: number, err?: string): void };
  const stream = (): EventEmitter & { write(): boolean; destroy(): void } =>
    Object.assign(new EventEmitter(), { write: () => true, destroy: () => undefined });
  Object.assign(c, { stdin: stream(), stdout: stream(), stderr: stream(), killed2: false });
  c.kill = (): boolean => {
    c.killed2 = true;
    return true;
  };
  c.finish = (code, err) => {
    if (err !== undefined) (c.stderr as unknown as EventEmitter).emit('data', Buffer.from(err));
    c.emit('close', code);
  };
  return c;
}

test('backoff goes 5, 15, 30, 30, and a frame resets it', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rec = recorder();
    const kids: Array<ReturnType<typeof inertChild>> = [];
    const spawn = (() => {
      const c = inertChild();
      kids.push(c);
      return c;
    }) as unknown as typeof realSpawn;
    const s = new SshSource({ target: 'h', sshPath: 'ssh', collector, events: rec.events, spawn });
    s.start();
    const waits: number[] = [];
    const next = (ms: number | undefined): void => {
      const last = kids[kids.length - 1];
      assert.ok(last !== undefined);
      last.finish(255, 'ssh: Could not resolve hostname h');
      const u = rec.log.filter((e) => e.t === 'state' && e.kind === 'unreachable').pop();
      assert.ok(u?.t === 'state');
      waits.push(u.retryInSec ?? -1);
      if (ms !== undefined) mock.timers.tick(ms);
    };
    next(5000);
    next(15000);
    next(30000);
    next(30000);
    assert.deepEqual(waits, [5, 15, 30, 30]);
    assert.equal(kids.length, 5);
    // a frame from the fifth connection resets the backoff
    (kids[4]?.stdout as unknown as EventEmitter).emit('data', Buffer.from('HELLO 1 posix\n'));
    next(undefined);
    assert.equal(waits[4], 5);
    s.stop();
  } finally {
    mock.timers.reset();
  }
});

test('stop ends the process and its retries, and emits nothing afterwards', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rec = recorder();
    const kids: Array<ReturnType<typeof inertChild>> = [];
    const spawn = (() => {
      const c = inertChild();
      kids.push(c);
      return c;
    }) as unknown as typeof realSpawn;
    const s = new SshSource({ target: 'h', sshPath: 'ssh', collector, events: rec.events, spawn });
    s.start();
    kids[0]?.finish(255, 'Permission denied');
    const before = rec.log.length;
    s.stop();
    mock.timers.tick(60_000);
    assert.equal(kids.length, 1, 'no reconnect after stop');
    s.start();
    s.stop();
    assert.equal(kids[1]?.killed2, true);
    kids[1]?.finish(255, 'boom');
    (kids[1]?.stdout as unknown as EventEmitter).emit('data', Buffer.from('HELLO 1 posix\n'));
    mock.timers.tick(60_000);
    assert.equal(kids.length, 2);
    assert.equal(rec.log.length, before + 1, 'only the connecting state of the restart');
  } finally {
    mock.timers.reset();
  }
});

test('stop kills a real connection', { timeout: 120_000 }, async () => {
  const rec = recorder();
  const kids: ChildProcess[] = [];
  const s = source(rec, fakeSpawn(tmpHome(), '', kids));
  s.start();
  await rec.waitFor((e) => e.t === 'state' && e.kind === 'connected');
  const exited = new Promise<void>((resolve) => kids[0]?.on('close', () => resolve()));
  s.stop();
  await exited;
  const n = rec.log.length;
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(rec.log.length, n);
});

test('a non-contiguous DATA offset is treated as a reset', () => {
  const rec = recorder();
  const kids: Array<ReturnType<typeof inertChild>> = [];
  const spawn = (() => {
    const c = inertChild();
    kids.push(c);
    return c;
  }) as unknown as typeof realSpawn;
  const s = new SshSource({ target: 'h', sshPath: 'ssh', collector, events: rec.events, spawn });
  s.start();
  const b64 = (t: string): string => Buffer.from(t).toString('base64');
  const out = kids[0]?.stdout as unknown as EventEmitter;
  const data = (off: number, text: string): void =>
    void out.emit('data', Buffer.from(`DATA ${b64('/f.jsonl')} ${off} ${b64(text)}\n`));
  out.emit('data', Buffer.from('HELLO 1 posix\n'));
  data(0, 'one\ntw');
  data(6, 'o\n');
  data(100, 'x\nthree\n'); // gap: begin again at 100, first (partial) line dropped
  out.emit('data', Buffer.from(`RESET ${b64('/f.jsonl')}\n`));
  data(0, 'four\n');
  s.stop();
  const trace = rec.log.filter((e) => e.t === 'line' || e.t === 'reset').map((e) => (e.t === 'line' ? e.line : 'RESET'));
  assert.deepEqual(trace, ['one', 'two', 'RESET', 'three', 'RESET', 'four']);
});

test('falls back to powershell when sh is missing', { skip: !windows && 'a Windows-only fallback', timeout: 120_000 }, async () => {
  const rec = recorder();
  let detected: string | undefined;
  const s = new SshSource({
    target: 'dev-box',
    sshPath: 'ssh',
    collector,
    events: rec.events,
    spawn: fakeSpawn(tmpHome(), 'nosh'),
    onOsDetected: (o) => (detected = o),
  });
  s.start();
  try {
    await rec.waitFor((e) => e.t === 'state' && e.kind === 'connected');
    assert.equal(detected, 'windows');
    assert.equal(rec.log.some((e) => e.t === 'state' && e.kind === 'unreachable'), false);
  } finally {
    s.stop();
  }
});

const POSIX = 'sh -s';
const POWERSHELL = 'powershell -NoProfile -Command -';

/** Wraps a spawn so the remote command of every connection is recorded, in order. */
function recording(spawn: typeof realSpawn, commands: string[]): typeof realSpawn {
  return ((cmd: string, args: string[], opts: object) => {
    commands.push(args[args.length - 1] ?? '');
    return (spawn as unknown as (c: string, a: string[], o: object) => ChildProcess)(cmd, args, opts);
  }) as unknown as typeof realSpawn;
}

test('shellMissing matches only a missing sh, not ssh\'s own "No such file" or "not found"', () => {
  for (const text of [
    'sh: not found',
    'bash: sh: command not found',
    'zsh: command not found: sh',
    "'sh' is not recognized as an internal or external command,\r\noperable program or batch file.",
    "sh : The term 'sh' is not recognized as the name of a cmdlet, function, script file, or operable program.",
    'exec request failed on channel 0',
  ]) {
    assert.equal(shellMissing(text), true, text);
  }
  for (const text of [
    'no such identity: /home/u/.ssh/id_x: No such file or directory\nu@h: Permission denied (publickey).',
    "Can't open user config file /home/u/.ssh/cfg: No such file or directory",
    '/bin/sh: 1: nc: not found\nkex_exchange_identification: Connection closed by remote host',
    'bash: line 1: nc: command not found',
    'ssh: Could not resolve hostname h: Name or service not known',
    'CreateProcessW failed error:2\r\nposix_spawnp: No such file or directory',
  ]) {
    assert.equal(shellMissing(text), false, text);
  }
});

test("ssh's own missing-identity error next to Permission denied keeps POSIX", { timeout: 120_000 }, async () => {
  const rec = recorder();
  const commands: string[] = [];
  const s = new SshSource({
    target: 'dev-box',
    sshPath: 'ssh',
    collector,
    events: rec.events,
    spawn: recording(fakeSpawn(tmpHome(), 'noidentity'), commands),
    backoffMs: [50],
  });
  s.start();
  try {
    await rec.waitFor((e) => e.t === 'state' && e.kind === 'unreachable');
    await rec.waitFor(() => commands.length >= 3);
    const u = rec.log.find((e) => e.t === 'state' && e.kind === 'unreachable');
    assert.ok(u?.t === 'state' && u.reason === 'auth failed', JSON.stringify(u));
    assert.deepEqual(commands.slice(0, 3), [POSIX, POSIX, POSIX]);
  } finally {
    s.stop();
  }
});

test('a missing sh falls back to PowerShell once, then back to POSIX when PowerShell fails too', { timeout: 120_000 }, async () => {
  const rec = recorder();
  const commands: string[] = [];
  const s = new SshSource({
    target: 'dev-box',
    sshPath: 'ssh',
    collector,
    events: rec.events,
    spawn: recording(fakeSpawn(tmpHome(), 'noshells'), commands),
    backoffMs: [50],
  });
  s.start();
  try {
    await rec.waitFor(() => commands.length >= 4);
    assert.deepEqual(commands.slice(0, 4), [POSIX, POWERSHELL, POSIX, POWERSHELL]);
    const u = rec.log.find((e) => e.t === 'state' && e.kind === 'unreachable');
    assert.ok(u?.t === 'state' && u.reason === 'bash: powershell: command not found', JSON.stringify(u));
  } finally {
    s.stop();
  }
});

/** An SshSource over inert children that records each connection's remote command. */
function inertRecording(
  rec: ReturnType<typeof recorder>,
  extra: object = {},
): { s: SshSource; kids: Array<ReturnType<typeof inertChild>>; commands: string[]; detected: string[] } {
  const kids: Array<ReturnType<typeof inertChild>> = [];
  const commands: string[] = [];
  const detected: string[] = [];
  const spawn = ((_cmd: string, args: string[]) => {
    commands.push(args[args.length - 1] ?? '');
    const c = inertChild();
    kids.push(c);
    return c;
  }) as unknown as typeof realSpawn;
  const s = new SshSource({
    target: 'h',
    sshPath: 'ssh',
    collector,
    events: rec.events,
    spawn,
    backoffMs: [1000],
    onOsDetected: (o) => detected.push(o),
    ...extra,
  });
  return { s, kids, commands, detected };
}

test('a POSIX machine connects again once the real fault is fixed', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rec = recorder();
    const { s, kids, commands, detected } = inertRecording(rec);
    s.start();
    const noKey = 'no such identity: /home/u/.ssh/id_x: No such file or directory\nu@h: Permission denied (publickey).\n';
    kids[0]!.finish(255, noKey);
    mock.timers.tick(1000);
    kids[1]!.finish(255, noKey);
    mock.timers.tick(1000);
    feed(kids[2]!, 'HELLO 1 posix\nEND\n');
    assert.deepEqual(commands, [POSIX, POSIX, POSIX]);
    assert.deepEqual(detected, ['posix']);
    assert.equal(rec.log[rec.log.length - 1]?.t === 'state' && (rec.log[rec.log.length - 1] as { kind: string }).kind, 'connected');
    s.stop();
  } finally {
    mock.timers.reset();
  }
});

test('after a HELLO, or with an OS hint, a missing sh does not switch to PowerShell', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rec = recorder();
    const seen = inertRecording(rec);
    seen.s.start();
    feed(seen.kids[0]!, 'HELLO 1 posix\nEND\n');
    seen.kids[0]!.finish(255, 'ssh: connection reset');
    mock.timers.tick(1000);
    seen.kids[1]!.finish(127, 'bash: sh: command not found');
    mock.timers.tick(1000);
    assert.deepEqual(seen.commands, [POSIX, POSIX, POSIX]);
    seen.s.stop();

    const hinted = inertRecording(recorder(), { osHint: 'posix' });
    hinted.s.start();
    hinted.kids[0]!.finish(127, 'sh: not found');
    mock.timers.tick(1000);
    assert.deepEqual(hinted.commands, [POSIX, POSIX]);
    hinted.s.stop();
  } finally {
    mock.timers.reset();
  }
});

function inertSource(rec: ReturnType<typeof recorder>): { s: SshSource; kids: Array<ReturnType<typeof inertChild>> } {
  const kids: Array<ReturnType<typeof inertChild>> = [];
  const spawn = (() => {
    const c = inertChild();
    kids.push(c);
    return c;
  }) as unknown as typeof realSpawn;
  return { s: new SshSource({ target: 'h', sshPath: 'ssh', collector, events: rec.events, spawn, backoffMs: [1000] }), kids };
}

const b64 = (t: string): string => Buffer.from(t).toString('base64');
const feed = (c: ReturnType<typeof inertChild>, text: string): void =>
  void (c.stdout as unknown as EventEmitter).emit('data', Buffer.from(text));

test('a status that vanished while the link was down is reported gone by the next connection', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rec = recorder();
    const { s, kids } = inertSource(rec);
    s.start();
    const body = b64(JSON.stringify({ sessionId: 'a', cwd: '/w', status: 'busy' }));
    const body2 = b64(JSON.stringify({ sessionId: 'b', cwd: '/w', status: 'busy' }));
    feed(kids[0]!, `HELLO 1 posix\nSTATUS 11 1 ${body}\nSTATUS 12 1 ${body2}\nEND\n`);
    kids[0]!.finish(255, 'ssh: connection reset');
    mock.timers.tick(1000);
    feed(kids[1]!, `HELLO 1 posix\nSTATUS 12 1 ${body2}\nEND\n`);
    const gone = rec.log.filter((e) => e.t === 'gone');
    assert.deepEqual(gone.map((e) => (e.t === 'gone' ? e.pid : -1)), [11]);
    feed(kids[1]!, 'END\n');
    assert.equal(rec.log.filter((e) => e.t === 'gone').length, 1);
    s.stop();
  } finally {
    mock.timers.reset();
  }
});

test('after a reconnect a resent file is reset first and no line is duplicated', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rec = recorder();
    const { s, kids } = inertSource(rec);
    s.start();
    const data = (off: number, text: string): string => `DATA ${b64('/f.jsonl')} ${off} ${b64(text)}\n`;
    feed(kids[0]!, `HELLO 1 posix\n${data(0, 'one\ntwo\n')}`);
    kids[0]!.finish(255, 'ssh: connection reset');
    mock.timers.tick(1000);
    feed(kids[1]!, `HELLO 1 posix\n${data(0, 'one\ntwo\nthree\n')}`);
    const trace = rec.log.filter((e) => e.t === 'line' || e.t === 'reset').map((e) => (e.t === 'line' ? e.line : 'RESET'));
    assert.deepEqual(trace, ['one', 'two', 'RESET', 'one', 'two', 'three']);
    s.stop();
  } finally {
    mock.timers.reset();
  }
});

test('old stderr does not decide the reason after a long connection', () => {
  const rec = recorder();
  const { s, kids } = inertSource(rec);
  s.start();
  (kids[0]!.stderr as unknown as EventEmitter).emit('data', Buffer.from('Permission denied (old noise)\n'));
  feed(kids[0]!, 'HELLO 1 posix\nCLOCK 1\n');
  kids[0]!.finish(255, 'client_loop: send disconnect: Broken pipe');
  const u = rec.log.find((e) => e.t === 'state' && e.kind === 'unreachable');
  assert.ok(u?.t === 'state' && u.reason === 'client_loop: send disconnect: Broken pipe');
  s.stop();
});

test('a spawn that throws is reported as unreachable and retried', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rec = recorder();
    let calls = 0;
    const spawn = (() => {
      calls++;
      throw new Error('spawn EINVAL');
    }) as unknown as typeof realSpawn;
    const s = new SshSource({ target: 'h', sshPath: 'ssh.cmd', collector, events: rec.events, spawn });
    s.start();
    const u = rec.log.find((e) => e.t === 'state' && e.kind === 'unreachable');
    assert.ok(u?.t === 'state' && u.reason === 'spawn EINVAL' && u.retryInSec === 5);
    mock.timers.tick(5000);
    assert.equal(calls, 2);
    s.stop();
    mock.timers.tick(60_000);
    assert.equal(calls, 2);
  } finally {
    mock.timers.reset();
  }
});
