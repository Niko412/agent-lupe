import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FrameParser } from '../../src/core/frames.ts';
import type { Frame } from '../../src/core/frames.ts';
import { buildCollector } from '../../src/node/collector.ts';
import type { CollectorParams } from '../../src/node/collector.ts';

const remoteDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'remote');
const windows = process.platform === 'win32';
const params: CollectorParams = { windowMinutes: 60, tailBytes: 2_097_152, maxLineBytes: 4_194_304, intervalSec: 1, excludeSlugs: [] };

interface Session {
  /** The frames of the next collection cycle, up to and including its END. */
  cycle(): Promise<Frame[]>;
  stop(): void;
}

function start(home: string, p: CollectorParams, kind: 'posix' | 'windows'): Session {
  const script = buildCollector(kind, p, remoteDir);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.CLAUDE_CONFIG_DIR;
  const child: ChildProcessWithoutNullStreams =
    kind === 'posix'
      ? spawn('sh', ['-s'], { env })
      : spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', '-'], { env });
  const parser = new FrameParser();
  const queue: Frame[] = [];
  let wake: (() => void) | undefined;
  child.stdout.on('data', (d: Buffer) => {
    for (const f of parser.push(d)) queue.push(f);
    wake?.();
  });
  child.stderr.on('data', () => undefined);
  child.stdin.on('error', () => undefined);
  child.stdin.write(script);
  // stdin stays open: `sh -s` and PowerShell keep reading it, and closing it is how a dropped ssh looks.
  return {
    async cycle() {
      const out: Frame[] = [];
      const deadline = Date.now() + 90_000;
      for (;;) {
        const f = queue.shift();
        if (f === undefined) {
          assert.ok(Date.now() < deadline, 'collector did not finish a cycle within 90 s');
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 1_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          continue;
        }
        out.push(f);
        if (f.type === 'END') return out;
      }
    },
    stop() {
      child.kill();
    },
  };
}

function tmpHome(name = 'home'): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lupe-collect-')), name);
}

function mkdirs(...p: string[]): string {
  const d = path.join(...p);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function dataOf(frames: Frame[], suffix: string): { offset: number; bytes: Buffer } | undefined {
  const parts = frames.filter((f) => f.type === 'DATA' && f.path.endsWith(suffix));
  if (parts.length === 0) return undefined;
  let next = -1;
  const bufs: Buffer[] = [];
  for (const f of parts) {
    if (f.type !== 'DATA') continue;
    if (next !== -1) assert.equal(f.offset, next, 'DATA chunks are contiguous');
    next = f.offset + f.payload.length;
    assert.ok(f.payload.length <= 196_608);
    bufs.push(Buffer.from(f.payload));
  }
  const first = parts[0];
  return { offset: first?.type === 'DATA' ? first.offset : 0, bytes: Buffer.concat(bufs) };
}

function suite(kind: 'posix' | 'windows', skip: string | false): void {
  const t = (name: string, fn: () => Promise<void>): void => {
    void test(`${kind}: ${name}`, { skip, timeout: 120_000 }, fn);
  };

  t('an empty home gives CLOCK and END', async () => {
    const home = tmpHome();
    fs.mkdirSync(home, { recursive: true });
    const s = start(home, params, kind);
    try {
      const frames = await s.cycle();
      assert.equal(frames[0]?.type, 'HELLO');
      assert.deepEqual(frames.slice(1).map((f) => f.type), ['CLOCK', 'END']);
      const hello = frames[0];
      assert.ok(hello?.type === 'HELLO' && hello.version === 1 && hello.os === kind);
      const clock = frames[1];
      assert.ok(clock?.type === 'CLOCK' && Math.abs(clock.nowMs - Date.now()) < 60_000);
    } finally {
      s.stop();
    }
  });

  t('a new log yields FILE and DATA with its bytes', async () => {
    const home = tmpHome();
    const dir = mkdirs(home, '.claude', 'projects', 'proj-a');
    const sub = mkdirs(dir, 'sess1', 'subagents');
    const body = '{"a":"привет 🚀"}\n{"b":2}\n';
    fs.writeFileSync(path.join(dir, 'x.jsonl'), body);
    fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), '{"c":3}\n');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored');
    fs.writeFileSync(path.join(sub, 'other.jsonl'), '{"d":4}\n');
    const s = start(home, params, kind);
    try {
      const frames = await s.cycle();
      const file = frames.find((f) => f.type === 'FILE' && f.path.endsWith('x.jsonl'));
      assert.ok(file?.type === 'FILE' && file.size === Buffer.byteLength(body));
      assert.ok(file.type === 'FILE' && Math.abs(file.mtimeMs - Date.now()) < 120_000);
      const d = dataOf(frames, 'x.jsonl');
      assert.equal(d?.offset, 0);
      assert.equal(d?.bytes.toString('utf8'), body);
      assert.equal(dataOf(frames, 'agent-1.jsonl')?.bytes.toString('utf8'), '{"c":3}\n');
      assert.equal(frames.some((f) => 'path' in f && f.path.endsWith('notes.txt')), false);
      assert.equal(frames.some((f) => 'path' in f && f.path.endsWith('other.jsonl')), false, 'only agent-*.jsonl under subagents');
    } finally {
      s.stop();
    }
  });

  t('appended bytes arrive in the next cycle', async () => {
    const home = tmpHome();
    const dir = mkdirs(home, '.claude', 'projects', 'proj-a');
    const log = path.join(dir, 'x.jsonl');
    fs.writeFileSync(log, '{"a":1}\n');
    const s = start(home, params, kind);
    try {
      await s.cycle();
      fs.appendFileSync(log, '{"b":2}\n');
      const second = await s.cycle();
      const d = dataOf(second, 'x.jsonl');
      assert.equal(d?.offset, 8);
      assert.equal(d?.bytes.toString('utf8'), '{"b":2}\n');
      const third = await s.cycle();
      assert.equal(third.some((f) => f.type === 'DATA' || f.type === 'FILE'), false, 'nothing new, nothing sent');
    } finally {
      s.stop();
    }
  });

  t('a shrunk file yields RESET', async () => {
    const home = tmpHome();
    const dir = mkdirs(home, '.claude', 'projects', 'proj-a');
    const log = path.join(dir, 'x.jsonl');
    fs.writeFileSync(log, '{"a":1}\n{"b":2}\n{"c":3}\n');
    const s = start(home, params, kind);
    try {
      await s.cycle();
      fs.writeFileSync(log, '{"z":9}\n');
      const frames = await s.cycle();
      const types = frames.map((f) => f.type);
      assert.ok(types.indexOf('RESET') !== -1 && types.indexOf('RESET') < types.indexOf('DATA'));
      const d = dataOf(frames, 'x.jsonl');
      assert.equal(d?.offset, 0);
      assert.equal(d?.bytes.toString('utf8'), '{"z":9}\n');
    } finally {
      s.stop();
    }
  });

  t('excluded slugs are not read', async () => {
    const home = tmpHome();
    const skipDir = mkdirs(home, '.claude', 'projects', 'skip-me');
    const keepDir = mkdirs(home, '.claude', 'projects', 'keep-me');
    fs.writeFileSync(path.join(skipDir, 'x.jsonl'), '{"a":1}\n');
    fs.writeFileSync(path.join(keepDir, 'y.jsonl'), '{"a":1}\n');
    const s = start(home, { ...params, excludeSlugs: ['skip-me', 'other'] }, kind);
    try {
      const frames = await s.cycle();
      assert.ok(frames.some((f) => f.type === 'DATA' && f.path.endsWith('y.jsonl')));
      assert.equal(frames.some((f) => 'path' in f && f.path.includes('skip-me')), false);
    } finally {
      s.stop();
    }
  });

  t('.key files are never named in the output', async () => {
    const home = tmpHome();
    const dir = mkdirs(home, '.claude', 'projects', 'proj-a');
    const sessions = mkdirs(home, '.claude', 'sessions');
    fs.writeFileSync(path.join(dir, 'x.jsonl'), '{"a":1}\n');
    fs.writeFileSync(path.join(dir, 'secret.key'), 'TOPSECRET');
    fs.writeFileSync(path.join(sessions, '123.key'), 'TOPSECRET');
    fs.writeFileSync(path.join(home, '.claude', 'top.key'), 'TOPSECRET');
    const s = start(home, params, kind);
    try {
      const frames = await s.cycle();
      for (const f of frames) {
        if ('path' in f) assert.equal(f.path.includes('.key'), false);
        if (f.type === 'DATA') assert.equal(Buffer.from(f.payload).includes('TOPSECRET'), false);
        if (f.type === 'STATUS') assert.fail('a .key file is not a status file');
      }
    } finally {
      s.stop();
    }
  });

  t('a 3 MB log sends only its last 2 MB', async () => {
    const home = tmpHome();
    const dir = mkdirs(home, '.claude', 'projects', 'proj-a');
    const line = `{"pad":"${'x'.repeat(89)}"}\n`; // 100 bytes
    const content = line.repeat(30_000);
    fs.writeFileSync(path.join(dir, 'big.jsonl'), content);
    const s = start(home, params, kind);
    try {
      const frames = await s.cycle();
      const d = dataOf(frames, 'big.jsonl');
      assert.equal(d?.offset, 3_000_000 - 2_097_152);
      assert.equal(d?.bytes.length, 2_097_152);
      assert.equal(d?.bytes.toString('latin1'), content.slice(3_000_000 - 2_097_152));
    } finally {
      s.stop();
    }
  });

  t('a path with spaces', async () => {
    const home = tmpHome('my home');
    const dir = mkdirs(home, '.claude', 'projects', 'two words');
    fs.writeFileSync(path.join(dir, 'my log.jsonl'), '{"a":1}\n');
    const s = start(home, params, kind);
    try {
      const frames = await s.cycle();
      const file = frames.find((f) => f.type === 'FILE');
      assert.ok(file?.type === 'FILE' && /two words[/\\]my log\.jsonl$/.test(file.path));
      assert.equal(dataOf(frames, 'my log.jsonl')?.bytes.toString('utf8'), '{"a":1}\n');
    } finally {
      s.stop();
    }
  });

  t('many stale logs produce no frames, and ids that are zero-padded or huge do not break a cycle', async () => {
    const home = tmpHome();
    const dir = mkdirs(home, '.claude', 'projects', 'proj-a');
    const sessions = mkdirs(home, '.claude', 'sessions');
    const old = new Date(Date.now() - 3 * 3_600_000);
    for (let i = 0; i < 200; i++) {
      const f = path.join(dir, 'old-' + i + '.jsonl');
      fs.writeFileSync(f, '{"a":1}\n');
      fs.utimesSync(f, old, old);
    }
    fs.writeFileSync(path.join(dir, 'new.jsonl'), '{"b":2}\n');
    fs.writeFileSync(path.join(sessions, '08.json'), '{}');
    fs.writeFileSync(path.join(sessions, '9999999999.json'), '{"pid":9999999999}');
    const s = start(home, params, kind);
    try {
      const frames = await s.cycle();
      const files = frames.filter((f) => f.type === 'FILE');
      assert.equal(files.length, 1);
      assert.ok(files[0]?.type === 'FILE' && files[0].path.endsWith('new.jsonl'));
      const statuses = frames.filter((f) => f.type === 'STATUS');
      assert.deepEqual(statuses.map((f) => (f.type === 'STATUS' ? f.pid : 0)), [9_999_999_999]);
      assert.ok(statuses.every((f) => f.type === 'STATUS' && !f.alive));
      assert.equal(frames[frames.length - 1]?.type, 'END');
      const next = await s.cycle();
      assert.equal(next.some((f) => f.type === 'FILE'), false);
    } finally {
      s.stop();
    }
  });

  t('a stale log is skipped until it changes, and status files report liveness', async () => {
    const home = tmpHome();
    const dir = mkdirs(home, '.claude', 'projects', 'proj-a');
    const sessions = mkdirs(home, '.claude', 'sessions');
    const log = path.join(dir, 'old.jsonl');
    fs.writeFileSync(log, '{"a":1}\n');
    const old = new Date(Date.now() - 3 * 3_600_000);
    fs.utimesSync(log, old, old);
    fs.writeFileSync(path.join(sessions, `${process.pid}.json`), '{"pid":1,"status":"busy"}');
    fs.writeFileSync(path.join(sessions, '999999999.json'), '{"pid":2}');
    fs.writeFileSync(path.join(sessions, 'abc.json'), '{}');
    const s = start(home, params, kind);
    try {
      const first = await s.cycle();
      assert.equal(first.some((f) => 'path' in f), false, 'a log outside the window is not read');
      const live = first.find((f) => f.type === 'STATUS' && f.pid === process.pid);
      assert.ok(live?.type === 'STATUS' && live.alive && live.json === '{"pid":1,"status":"busy"}');
      const dead = first.find((f) => f.type === 'STATUS' && f.pid === 999_999_999);
      assert.ok(dead?.type === 'STATUS' && !dead.alive);
      assert.equal(first.filter((f) => f.type === 'STATUS').length, 2);
      fs.rmSync(path.join(sessions, '999999999.json'));
      const second = await s.cycle();
      assert.ok(second.some((f) => f.type === 'GONE' && f.pid === 999_999_999));
      const third = await s.cycle();
      assert.equal(third.some((f) => f.type === 'GONE'), false);
    } finally {
      s.stop();
    }
  });
}

suite('posix', windows ? 'the posix collector runs on Linux and macOS' : false);
suite('windows', windows ? false : 'the PowerShell collector runs on Windows');

test('buildCollector writes the parameters first and validates slugs', () => {
  const sh = buildCollector('posix', { ...params, excludeSlugs: ['a-b', 'C1'] }, remoteDir);
  assert.match(sh, /^AL_WINDOW=60\nAL_TAIL=2097152\nAL_MAXLINE=4194304\nAL_INTERVAL=1\nAL_EXCLUDE='a-b C1'\n/);
  const ps = buildCollector('windows', { ...params, excludeSlugs: ['a-b', 'C1'] }, remoteDir);
  assert.match(ps, /^\$AL_WINDOW = 60\n\$AL_TAIL = 2097152\n\$AL_MAXLINE = 4194304\n\$AL_INTERVAL = 1\n\$AL_EXCLUDE = @\('a-b','C1'\)\n/);
  for (const bad of ["a'b", 'a b', '', "x';rm -rf ~;'", 'a/b', '$(id)', 'ä']) {
    assert.throws(() => buildCollector('posix', { ...params, excludeSlugs: [bad] }, remoteDir), /invalid slug/);
    assert.throws(() => buildCollector('windows', { ...params, excludeSlugs: [bad] }, remoteDir), /invalid slug/);
  }
  assert.throws(() => buildCollector('posix', { ...params, windowMinutes: Number('1; rm') }, remoteDir));
});

test('collect.ps1 parses without errors', { skip: spawnSync('powershell', ['-NoProfile', '-Command', '1'], { stdio: 'ignore' }).error !== undefined && 'no powershell' }, () => {
  const file = path.join(remoteDir, 'collect.ps1');
  const cmd =
    "$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($args[0], [ref]$t, [ref]$e); " +
    "$e | ForEach-Object { $_.Message + ' at line ' + $_.Extent.StartLineNumber }; 'errors=' + @($e).Count";
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '& { ' + cmd + ' }', file], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'errors=0', r.stdout + r.stderr);
});

test('collect.sh passes sh -n', { skip: spawnSync('sh', ['-c', ':'], { stdio: 'ignore' }).error !== undefined && 'no sh' }, () => {
  const r = spawnSync('sh', ['-n', path.join(remoteDir, 'collect.sh')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
