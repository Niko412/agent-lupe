import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalSource } from '../../src/node/local.ts';
import type { ReadOnlyFs, SourceEvents } from '../../src/node/local.ts';
import type { StatusRecord } from '../../src/core/status.ts';

interface Rec {
  lines: { file: string; line: string }[];
  statuses: StatusRecord[];
  gone: number[];
  resets: string[];
  states: string[];
  events: SourceEvents;
}

function recorder(): Rec {
  const r: Rec = { lines: [], statuses: [], gone: [], resets: [], states: [], events: undefined as never };
  r.events = {
    line: (file, line) => r.lines.push({ file, line }),
    reset: (file) => r.resets.push(file),
    status: (rec) => r.statuses.push(rec),
    statusGone: (pid) => r.gone.push(pid),
    clock: () => undefined,
    state: (s) => r.states.push(s.kind),
  };
  return r;
}

async function waitFor(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail('timed out waiting');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function tmpConfig(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lupe-'));
}

function put(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function source(dir: string, r: Rec, extra: Partial<ConstructorParameters<typeof LocalSource>[0]> = {}): LocalSource {
  return new LocalSource({
    configDir: dir,
    windowMinutes: 60,
    excludeSlugs: () => new Set(),
    events: r.events,
    pollMs: 20,
    ...extra,
  });
}

test('emits lines appended after start, including subagent logs', async () => {
  const dir = tmpConfig();
  const log = path.join(dir, 'projects', 'slug-a', 's1.jsonl');
  const sub = path.join(dir, 'projects', 'slug-a', 's1', 'subagents', 'agent-x.jsonl');
  put(log, 'one\n');
  put(sub, 's-one\n');
  const r = recorder();
  const src = source(dir, r);
  src.start();
  try {
    await waitFor(() => r.lines.length === 2);
    assert.ok(r.states.includes('connected'));
    fs.appendFileSync(log, 'two\nthr');
    await waitFor(() => r.lines.some((l) => l.line === 'two'));
    fs.appendFileSync(log, 'ee\n');
    await waitFor(() => r.lines.some((l) => l.line === 'three'));
    assert.deepEqual(r.lines.filter((l) => l.file === log).map((l) => l.line), ['one', 'two', 'three']);
    assert.deepEqual(r.lines.filter((l) => l.file === sub).map((l) => l.line), ['s-one']);
  } finally {
    src.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skips files older than the window', async () => {
  const dir = tmpConfig();
  const old = path.join(dir, 'projects', 's', 'old.jsonl');
  const fresh = path.join(dir, 'projects', 's', 'fresh.jsonl');
  put(old, 'old\n');
  put(fresh, 'fresh\n');
  const past = new Date(Date.now() - 3 * 3600_000);
  fs.utimesSync(old, past, past);
  const r = recorder();
  const src = source(dir, r);
  src.start();
  try {
    await waitFor(() => r.lines.length >= 1);
    await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(r.lines.map((l) => l.line), ['fresh']);
  } finally {
    src.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skips excluded slugs', async () => {
  const dir = tmpConfig();
  put(path.join(dir, 'projects', 'skip-me', 'a.jsonl'), 'no\n');
  put(path.join(dir, 'projects', 'keep', 'b.jsonl'), 'yes\n');
  const r = recorder();
  const src = source(dir, r, { excludeSlugs: () => new Set(['skip-me']) });
  src.start();
  try {
    await waitFor(() => r.lines.length >= 1);
    await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(r.lines.map((l) => l.line), ['yes']);
  } finally {
    src.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads only <digits>.json in sessions and never opens .key', async () => {
  const dir = tmpConfig();
  const status = { sessionId: 'sid', cwd: '/w', status: 'busy', pid: process.pid };
  put(path.join(dir, 'sessions', `${process.pid}.json`), JSON.stringify(status));
  put(path.join(dir, 'sessions', `${process.pid}.abc.key`), 'SECRET');
  put(path.join(dir, 'sessions', 'notes.json'), '{}');
  put(path.join(dir, 'projects', 's', 'a.jsonl'), 'x\n');
  const opened: string[] = [];
  const real: ReadOnlyFs = {
    open: (f, fl) => (opened.push(f), fsp.open(f, fl)),
    readdir: (d) => fsp.readdir(d),
    stat: (f) => fsp.stat(f),
  };
  const r = recorder();
  const src = source(dir, r, { fs: real });
  src.start();
  try {
    await waitFor(() => r.statuses.length >= 1 && r.lines.length >= 1);
    await new Promise((res) => setTimeout(res, 100));
    const names = opened.map((f) => path.basename(f));
    assert.ok(names.includes(`${process.pid}.json`), 'the spy sees the status file open');
    assert.ok(names.includes('a.jsonl'), 'the spy sees the log open');
    assert.deepEqual(names.filter((n) => n.endsWith('.key') || n === 'notes.json'), []);
    assert.equal(r.statuses.length, 1);
    assert.equal(r.statuses[0]?.alive, true);
  } finally {
    src.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reports a status file whose pid is dead as not alive, and gone when removed', async () => {
  const dir = tmpConfig();
  const dead = 2_000_000_000;
  const file = path.join(dir, 'sessions', `${dead}.json`);
  put(file, JSON.stringify({ sessionId: 'sid', cwd: '/w', status: 'idle' }));
  const r = recorder();
  const src = source(dir, r);
  src.start();
  try {
    await waitFor(() => r.statuses.length >= 1);
    assert.equal(r.statuses[0]?.pid, dead);
    assert.equal(r.statuses[0]?.alive, false);
    fs.rmSync(file);
    await waitFor(() => r.gone.length >= 1);
    assert.deepEqual(r.gone, [dead]);
  } finally {
    src.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing config folder emits nothing and no error', async () => {
  const dir = path.join(tmpConfig(), 'does-not-exist');
  const r = recorder();
  const src = source(dir, r);
  src.start();
  await new Promise((res) => setTimeout(res, 120));
  src.stop();
  assert.deepEqual([r.lines, r.statuses, r.gone, r.resets], [[], [], [], []]);
});

test('a log that shrinks emits reset and is read again', async () => {
  const dir = tmpConfig();
  const log = path.join(dir, 'projects', 's', 'a.jsonl');
  put(log, 'aaaaaaaa\nbbbbbbbb\n');
  const r = recorder();
  const src = source(dir, r);
  src.start();
  try {
    await waitFor(() => r.lines.length === 2);
    fs.writeFileSync(log, 'c\n');
    await waitFor(() => r.resets.length === 1);
    await waitFor(() => r.lines.some((l) => l.line === 'c'));
  } finally {
    src.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const st = fs.statSync(p);
      out.push(`${p}|${st.mtimeMs}|${st.size}`);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}

test('writes nothing', async () => {
  const dir = tmpConfig();
  put(path.join(dir, 'projects', 's', 'a.jsonl'), 'x\ny\n');
  put(path.join(dir, 'projects', 's', 'a', 'subagents', 'agent-1.jsonl'), 'z\n');
  put(path.join(dir, 'sessions', '2000000000.json'), JSON.stringify({ sessionId: 'sid' }));
  put(path.join(dir, 'sessions', '2000000000.h.key'), 'k');
  const before = snapshot(dir);
  const r = recorder();
  const src = source(dir, r);
  src.start();
  try {
    await waitFor(() => r.lines.length === 3 && r.statuses.length === 1);
    await new Promise((res) => setTimeout(res, 100));
  } finally {
    src.stop();
  }
  assert.deepEqual(snapshot(dir), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a burst of file events makes a bounded number of scans, and a later change is still read', async () => {
  const dir = tmpConfig();
  const log = path.join(dir, 'projects', 's', 'a.jsonl');
  put(log, 'first\n');
  let scans = 0;
  const r = recorder();
  const events: SourceEvents = { ...r.events, clock: () => void scans++ };
  const src = source(dir, r, { events, pollMs: 1000, minGapMs: 150 });
  src.start();
  try {
    await waitFor(() => r.lines.length === 1);
    const before = scans;
    const burstEnd = Date.now() + 450;
    let n = 0;
    while (Date.now() < burstEnd) {
      fs.appendFileSync(log, `burst ${n++}
`);
      await new Promise((res) => setTimeout(res, 2));
    }
    assert.ok(n > 30, 'the burst wrote many times');
    const during = scans - before;
    assert.ok(during <= 6, `scans during the burst: ${during}`);
    fs.appendFileSync(log, 'later\n');
    await waitFor(() => r.lines.some((l) => l.line === 'later'));
  } finally {
    src.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
