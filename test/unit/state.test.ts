import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionModel } from '../../src/core/session.ts';
import { claudeProjectSlug, deriveState, formatAge } from '../../src/core/state.ts';
import type { StatusRecord } from '../../src/core/status.ts';
import type { Limits, LogRecord } from '../../src/core/types.ts';

const LIMITS: Limits = { maxEvents: 200, maxOutputBytes: 65536 };
const O = { busyMs: 30_000, noResultMs: 30_000 };
const NOW = 1_000_000;

const rec = (over: Partial<LogRecord>): LogRecord => ({
  type: 'assistant', at: 1000, isSidechain: false, isMeta: false, isCompactSummary: false, blocks: [], ...over,
});
const toolUse = (id: string, at: number, name = 'Bash', input: unknown = { command: `cmd ${id}` }): LogRecord =>
  rec({ at, role: 'assistant', uuid: `u-${id}`, blocks: [{ type: 'tool_use', id, name, input }] });
const toolRes = (id: string, at: number): LogRecord =>
  rec({ at, type: 'user', role: 'user', blocks: [{ type: 'tool_result', toolUseId: id, text: 'done', isError: false }] });
const said = (at: number): LogRecord =>
  rec({ at, role: 'assistant', uuid: `s${at}`, blocks: [{ type: 'text', text: 'hello' }] });
const st = (status: string, alive = true): StatusRecord => ({ pid: 1, sessionId: 's', cwd: '/w', status, alive });
const model = (...recs: LogRecord[]): SessionModel => {
  const m = new SessionModel('s', LIMITS);
  for (const r of recs) m.apply(r);
  return m;
};

test('status waiting beats a pending tool', () => {
  const v = deriveState(model(toolUse('a', NOW - 1000)), st('waiting'), NOW, O);
  assert.equal(v.state, 'waiting for you');
  assert.equal(v.actionLong, 'Waiting for you: Bash cmd a');
});

test('status waiting without a pending tool', () => {
  const v = deriveState(model(said(NOW - 1000)), st('waiting'), NOW, O);
  assert.equal(v.state, 'waiting for you');
  assert.equal(v.actionLong, 'Waiting for you');
});

test('pending tool under 30 s is running', () => {
  const v = deriveState(model(toolUse('a', NOW - 29_999)), undefined, NOW, O);
  assert.equal(v.state, 'running');
  assert.equal(v.action, 'Bash  cmd a');
});

test('pending tool at 30 s is no result', () => {
  const v = deriveState(model(toolUse('a', NOW - 30_000)), undefined, NOW, O);
  assert.equal(v.state, 'no result');
  assert.equal(v.actionLong, 'No result for 30s: still running, or waiting (no status file to tell)');
});

test('a pending tool beats status idle', () => {
  assert.equal(deriveState(model(toolUse('a', NOW - 1000)), st('idle'), NOW, O).state, 'running');
});

test('status busy is busy', () => {
  const v = deriveState(model(said(NOW - 600_000)), st('busy'), NOW, O);
  assert.equal(v.state, 'busy');
  assert.equal(v.action, 'thinking…');
});

test('last event under 30 s is busy', () => {
  assert.equal(deriveState(model(said(NOW - 29_000)), undefined, NOW, O).state, 'busy');
});

test('otherwise idle', () => {
  const v = deriveState(model(said(NOW - 30_000)), undefined, NOW, O);
  assert.equal(v.state, 'idle');
  assert.equal(v.action, 'idle');
  assert.equal(deriveState(model(said(NOW - 600_000)), st('idle'), NOW, O).state, 'idle');
});

test("a dead pid's status is ignored", () => {
  assert.equal(deriveState(model(said(NOW - 600_000)), st('busy', false), NOW, O).state, 'idle');
  assert.equal(deriveState(model(said(NOW - 600_000)), st('waiting', false), NOW, O).state, 'idle');
});

test('an unknown status value is shown as its own state', () => {
  const v = deriveState(model(said(NOW - 600_000)), st('compacting'), NOW, O);
  assert.equal(v.state, 'compacting');
  assert.equal(v.action, 'compacting');
});

test("a subagent's pending tool makes the parent's action agent: <text>", () => {
  const m = new SessionModel('s', LIMITS);
  m.apply(toolUse('t', NOW - 100_000, 'Task', { description: 'explore' }));
  m.apply(toolUse('x', NOW - 5_000, 'Grep', { pattern: 'foo', path: 'src' }), 'a1');
  const v = deriveState(m, undefined, NOW, O);
  assert.equal(v.state, 'running');
  assert.equal(v.action, 'agent: "foo" in src');
});

test('a parent is no result only when the subagent tool is pending 30 s or more', () => {
  const m = new SessionModel('s', LIMITS);
  m.apply(toolUse('t', NOW - 100_000, 'Agent', { description: 'explore' }));
  m.apply(toolUse('x', NOW - 40_000), 'a1');
  const v = deriveState(m, undefined, NOW, O);
  assert.equal(v.state, 'no result');
  assert.ok(v.action.startsWith('agent: '));
  assert.equal(v.actionLong, 'No result for 40s: still running, or waiting (no status file to tell)');
});

test('a subagent that finished its tools keeps the parent running', () => {
  const m = new SessionModel('s', LIMITS);
  m.apply(toolUse('t', NOW - 100_000, 'Task', { description: 'explore' }));
  m.apply(toolUse('x', NOW - 90_000), 'a1');
  m.apply(toolRes('x', NOW - 80_000));
  m.apply(rec({ at: NOW - 70_000, role: 'assistant', uuid: 'q', blocks: [{ type: 'text', text: 'thinking about it' }] }), 'a1');
  const v = deriveState(m, undefined, NOW, O);
  assert.equal(v.state, 'running');
  assert.equal(v.action, 'agent: thinking about it');
});

test('a Task with no subagent events yet follows the plain pending rule', () => {
  const v = deriveState(model(toolUse('t', NOW - 100_000, 'Task', { description: 'explore' })), undefined, NOW, O);
  assert.equal(v.state, 'no result');
});

test('format not recognised when more than half of the last 20 lines failed', () => {
  const m = model(said(NOW - 1000));
  m.version = '9.9.9';
  for (let i = 0; i < 20; i++) m.noteBadLine();
  const v = deriveState(m, undefined, NOW, O);
  assert.equal(v.state, 'format not recognised');
  assert.equal(v.action, 'format not recognised (Claude Code 9.9.9)');
});

test('exactly half bad lines is still recognised', () => {
  const m = model();
  for (let i = 0; i < 10; i++) m.noteBadLine();
  m.apply(said(NOW - 600_000));
  for (let i = 0; i < 9; i++) m.apply(said(NOW - 600_000));
  assert.equal(deriveState(m, undefined, NOW, O).state, 'idle');
});

test('a Bash command with newlines is one line in the action but full in actionLong', () => {
  const m = model(toolUse('a', NOW - 1000, 'Bash', { command: 'echo a\n\n  echo b' }));
  const v = deriveState(m, undefined, NOW, O);
  assert.equal(v.action, 'Bash  echo a echo b');
  const w = deriveState(m, st('waiting'), NOW, O);
  assert.equal(w.action, 'Bash  echo a echo b');
  assert.equal(w.actionLong, 'Waiting for you: Bash echo a\n\n  echo b');
});

test('formatAge', () => {
  const cases: Array<[number, string]> = [
    [0, '0s'], [59_000, '59s'], [60_000, '1m'], [3_599_000, '60m'], [3_600_000, '1h'], [-5_000, '0s'], [7_300_000, '2h'],
  ];
  for (const [ms, want] of cases) assert.equal(formatAge(ms), want, String(ms));
});

test('claudeProjectSlug', () => {
  assert.equal(claudeProjectSlug('c:\\git\\OrcaScreen'), 'c--git-OrcaScreen');
  assert.equal(claudeProjectSlug('/home/ci/git/OrcaScreen'), '-home-ci-git-OrcaScreen');
  assert.equal(claudeProjectSlug('C:\\Users\\A B\\repo'), 'C--Users-A-B-repo');
});

test('no result drops the no-status-file hint when a live status file exists', () => {
  const m = model(toolUse('a', NOW - 30_000));
  assert.equal(deriveState(m, st('busy'), NOW, O).actionLong, 'No result for 30s: still running, or waiting');
  assert.equal(deriveState(m, st('idle'), NOW, O).actionLong, 'No result for 30s: still running, or waiting');
  assert.equal(deriveState(m, st('busy', false), NOW, O).actionLong, 'No result for 30s: still running, or waiting (no status file to tell)');
});

test('waiting beats format not recognised', () => {
  const m = model(said(NOW - 1000));
  for (let i = 0; i < 20; i++) m.noteBadLine();
  assert.equal(deriveState(m, st('waiting'), NOW, O).state, 'waiting for you');
});

test('a pending tool beats an unknown status', () => {
  assert.equal(deriveState(model(toolUse('a', NOW - 1000)), st('compacting'), NOW, O).state, 'running');
});

test('waiting with only a subagent pending tool', () => {
  const m = new SessionModel('s', LIMITS);
  m.apply(toolUse('x', NOW - 5_000, 'Grep', { pattern: 'foo', path: 'src' }), 'a1');
  const v = deriveState(m, st('waiting'), NOW, O);
  assert.equal(v.state, 'waiting for you');
  assert.equal(v.actionLong, 'Waiting for you: Grep "foo" in src');
});

test('an empty subagent text falls back to working…', () => {
  const m = new SessionModel('s', LIMITS);
  m.apply(toolUse('t', NOW - 10_000, 'Task', { description: 'explore' }));
  m.apply(toolUse('x', NOW - 5_000, 'Task', {}), 'a1');
  assert.equal(deriveState(m, undefined, NOW, O).action, 'agent: working…');
});
