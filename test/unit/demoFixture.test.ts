import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseLogLine } from '../../src/core/logLine.ts';
import { SessionModel } from '../../src/core/session.ts';
import { parseStatusFile } from '../../src/core/status.ts';
import type { StatusRecord } from '../../src/core/status.ts';
import { buildRow } from '../../src/core/viewModel.ts';
import type { SessionRow } from '../../src/core/viewModel.ts';

// The demo home (test/fixtures/demo-home/.claude) is what the sidebar, the detail tab and the screenshot show. Its
// times are fixed; at 09:00:50 on the fixture's day each session is in the state it was written for. A status file's
// pid is not running at test time, so the statuses are read as live here; integration tests start a process and
// write its pid when they need a live one.
const HOME = path.join(import.meta.dirname, '..', 'fixtures', 'demo-home', '.claude');
const NOW = Date.parse('2026-12-09T09:00:50.000Z');
const O = { busyMs: 30_000, noResultMs: 30_000 };

function load(): Map<string, SessionRow> {
  const models = new Map<string, SessionModel>();
  const feed = (file: string, sid: string, agent?: string): void => {
    const m = models.get(sid) ?? new SessionModel(sid, { maxEvents: 200, maxOutputBytes: 65_536 });
    models.set(sid, m);
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line === '') continue;
      const rec = parseLogLine(line);
      assert.ok(rec !== null, `${file}: a line does not parse`);
      m.apply(rec, agent);
    }
  };
  const projects = path.join(HOME, 'projects');
  for (const slug of fs.readdirSync(projects)) {
    for (const name of fs.readdirSync(path.join(projects, slug))) {
      if (name.endsWith('.jsonl')) feed(path.join(projects, slug, name), name.slice(0, -6));
    }
    for (const name of fs.readdirSync(path.join(projects, slug))) {
      const sub = path.join(projects, slug, name, 'subagents');
      if (!fs.existsSync(sub)) continue;
      for (const a of fs.readdirSync(sub)) feed(path.join(sub, a), name, a.slice(0, -6));
    }
  }
  const statuses = new Map<string, StatusRecord>();
  for (const f of fs.readdirSync(path.join(HOME, 'sessions'))) {
    const r = parseStatusFile(f, fs.readFileSync(path.join(HOME, 'sessions', f), 'utf8'), true);
    assert.ok(r !== null, `${f} does not parse`);
    statuses.set(r.sessionId, r);
  }
  const rows = new Map<string, SessionRow>();
  for (const [sid, model] of models) {
    const status = statuses.get(sid);
    const row = buildRow({ machineId: 'local', host: 'this PC', sessionId: sid, model, ...(status ? { status } : {}) }, NOW, O);
    rows.set(row.title, row);
  }
  return rows;
}

test('the demo home has two projects, four sessions and one subagent', () => {
  assert.deepEqual(fs.readdirSync(path.join(HOME, 'projects')).sort(), ['C--demo-harbor-api', 'C--demo-harbor-web']);
  const rows = load();
  assert.deepEqual([...rows.keys()].sort(), ['Header flicker', 'Release 0.4', 'Unused styles', 'Upload rate limiter']);
  assert.deepEqual(new Set([...rows.values()].map((r) => r.folder)), new Set(['harbor-api', 'harbor-web']));
});

test('each demo session is in the state it was written for', () => {
  const rows = load();
  assert.equal(rows.get('Release 0.4')?.state, 'waiting for you');
  assert.deepEqual(rows.get('Release 0.4')?.call, { tool: 'Bash', text: 'npm publish --access public' });
  assert.equal(rows.get('Upload rate limiter')?.state, 'running');
  assert.match(rows.get('Upload rate limiter')?.action ?? '', /npm test -- rateLimit/);
  assert.equal(rows.get('Header flicker')?.state, 'idle');
  assert.equal(rows.get('Unused styles')?.state, 'running');
  assert.match(rows.get('Unused styles')?.action ?? '', /^agent: /);
});

test('the demo home holds no key files and only logs and status files', () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const f of walk(HOME)) {
    const rel = path.relative(HOME, f).split(path.sep).join('/');
    assert.match(rel, /^(?:projects\/[^/]+\/(?:[^/]+\.jsonl|[^/]+\/subagents\/agent-[^/]+\.jsonl)|sessions\/\d+\.json)$/, rel);
  }
});
