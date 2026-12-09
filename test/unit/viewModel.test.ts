import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionModel } from '../../src/core/session.ts';
import { buildDetail, buildRow, keepLastDetail, resultMark, statusBarText, summaryLine } from '../../src/core/viewModel.ts';
import type { SessionEvent } from '../../src/core/types.ts';
import type { SessionRow } from '../../src/core/viewModel.ts';
import type { Limits, LogRecord } from '../../src/core/types.ts';

const LIMITS: Limits = { maxEvents: 200, maxOutputBytes: 65536 };
const O = { busyMs: 30_000, noResultMs: 30_000 };
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);

const rec = (over: Partial<LogRecord>): LogRecord => ({
  type: 'assistant', at: NOW, isSidechain: false, isMeta: false, isCompactSummary: false, blocks: [], ...over,
});
const row = (state: string): SessionRow => ({
  key: 'k', machineId: 'local', folder: 'f', branch: '', title: 't', state, age: '1s', action: '', said: '',
});

function sample(): SessionModel {
  const m = new SessionModel('s1', LIMITS);
  m.apply(rec({ at: NOW - 90_000, type: 'user', role: 'user', uuid: 'a', cwd: 'c:\\git\\OrcaScreen', gitBranch: 'main',
    blocks: [{ type: 'text', text: 'please fix' }] }));
  m.apply(rec({ at: NOW - 80_000, role: 'assistant', uuid: 'b', blocks: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] }));
  m.apply(rec({ at: NOW - 70_000, type: 'user', role: 'user', uuid: 'c', blocks: [{ type: 'tool_result', toolUseId: 't1', text: 'l1\nl2\nl3\n', isError: false }] }));
  m.apply(rec({ at: NOW - 60_000, role: 'assistant', uuid: 'd', blocks: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/x' } }] }));
  m.apply(rec({ at: NOW - 59_000, type: 'user', role: 'user', uuid: 'e', blocks: [{ type: 'tool_result', toolUseId: 't2', text: 'boom', isError: true }] }));
  m.apply(rec({ at: NOW - 50_000, role: 'assistant', uuid: 'f', blocks: [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'sleep 99' } }] }));
  return m;
}

test('a row carries folder, branch, state, age and action', () => {
  const r = buildRow({ machineId: 'local', host: 'local', sessionId: 's1', model: sample() }, NOW, O);
  assert.equal(r.key, 'local|s1');
  assert.equal(r.folder, 'OrcaScreen');
  assert.equal(r.branch, 'main');
  assert.equal(r.title, 'OrcaScreen');
  assert.equal(r.state, 'no result');
  assert.equal(r.age, '50s');
  assert.equal(r.said, '');
});

test('the status file name is the row title; the log title is next', () => {
  const m = sample();
  m.title = 'From log';
  const input = { machineId: 'local', host: 'local', sessionId: 's1', model: m };
  assert.equal(buildRow(input, NOW, O).title, 'From log');
  const status = { pid: 1, sessionId: 's1', cwd: '/w', name: 'Named', status: 'idle', alive: true };
  assert.equal(buildRow({ ...input, status }, NOW, O).title, 'Named');
});

test('detail events are newest first with local HH:MM:SS, outputs and notes', () => {
  const d = buildDetail({ machineId: 'local', host: 'this PC', sessionId: 's1', model: sample() }, NOW, O);
  assert.equal(d.sid, 's1');
  assert.equal(d.host, 'this PC');
  assert.match(d.actionLong, /^No result for 50s/);
  assert.deepEqual(d.events.map((e) => e.label), ['Bash', 'Read', 'Bash', 'you']);
  const at = (ms: number): string => {
    const x = new Date(ms);
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`;
  };
  assert.equal(d.events[0]!.time, at(NOW - 50_000));
  assert.equal(d.events[0]!.noteKind, 'no result');
  assert.equal(d.events[0]!.note, 'no result yet');
  assert.equal(d.events[0]!.output, undefined);
  assert.equal(d.events[1]!.noteKind, 'failed');
  assert.equal(d.events[1]!.output, 'boom');
  assert.equal(d.events[1]!.outputLines, 1);
  assert.equal(d.events[2]!.noteKind, 'ok');
  assert.equal(d.events[2]!.outputLines, 3);
  assert.equal(d.events[3]!.noteKind, '');
});

test('a recent pending tool is running; subagent events carry the agent note', () => {
  const m = new SessionModel('s1', LIMITS);
  m.apply(rec({ at: NOW - 5_000, role: 'assistant', uuid: 'p', blocks: [{ type: 'tool_use', id: 'p1', name: 'Task', input: { description: 'dig' } }] }));
  m.apply(rec({ at: NOW - 2_000, role: 'assistant', uuid: 'q', blocks: [{ type: 'tool_use', id: 'q1', name: 'Read', input: { file_path: '/y' } }] }), 'agent-7');
  const d = buildDetail({ machineId: 'local', host: 'local', sessionId: 's1', model: m }, NOW, O);
  assert.equal(d.events[0]!.agent, 'agent-7');
  assert.equal(d.events[0]!.noteKind, 'running');
  assert.equal(d.events[1]!.agent, undefined);
  assert.equal(d.events[1]!.noteKind, '', 'an older pending call has no mark');
  assert.equal(d.events[1]!.kind, 'tool');
  assert.equal(d.action, 'agent: /y');
});

test('long replies keep full text', () => {
  const long = 'x'.repeat(5000);
  const m = new SessionModel('s1', LIMITS);
  m.apply(rec({ role: 'assistant', uuid: 'z', blocks: [{ type: 'text', text: long }] }));
  const input = { machineId: 'local', host: 'local', sessionId: 's1', model: m };
  assert.equal(buildRow(input, NOW, O).said, long);
  assert.equal(buildDetail(input, NOW, O).events[0]!.text, long);
});

test('summaryLine for 60 and 30 minutes; busy counts running and busy', () => {
  const rows = [row('running'), row('busy'), row('waiting for you'), row('no result'), row('idle')];
  assert.equal(summaryLine(rows, 60), '5 sessions active in the last hour · 2 busy · 1 waiting for you · 1 with no result');
  assert.equal(summaryLine(rows, 30), '5 sessions active in the last 30 minutes · 2 busy · 1 waiting for you · 1 with no result');
});

test('statusBarText', () => {
  const rows = [row('running'), row('busy'), row('waiting for you'), row('no result'), row('idle')];
  assert.equal(statusBarText(rows), 'Agent Lupe: 2 busy · 1 waiting · 1 with no result');
});

test('a failed subagent tool keeps its failed note and carries the agent name', () => {
  const m = new SessionModel('s1', LIMITS);
  m.apply(rec({ at: NOW - 5_000, role: 'assistant', uuid: 'q', blocks: [{ type: 'tool_use', id: 'q1', name: 'Read', input: { file_path: '/y' } }] }), 'agent-7');
  m.apply(rec({ at: NOW - 4_000, type: 'user', role: 'user', uuid: 'r', blocks: [{ type: 'tool_result', toolUseId: 'q1', text: 'nope', isError: true }] }), 'agent-7');
  const e = buildDetail({ machineId: 'local', host: 'local', sessionId: 's1', model: m }, NOW, O).events[0]!;
  assert.equal(e.note, 'failed');
  assert.equal(e.noteKind, 'failed');
  assert.equal(e.agent, 'agent-7');
});

test('a session with no events has an empty age', () => {
  const m = new SessionModel('s1', LIMITS);
  assert.equal(buildRow({ machineId: 'local', host: 'local', sessionId: 's1', model: m }, NOW, O).age, '');
});

test('summaryLine says 1 session for exactly one', () => {
  assert.equal(summaryLine([row('busy')], 60), '1 session active in the last hour · 1 busy · 0 waiting for you · 0 with no result');
});

const toolEv = (over: Partial<SessionEvent> = {}): SessionEvent => ({ id: 'e', at: NOW, kind: 'tool', text: 'npm test', tool: 'Bash', ...over });

test('the newest pending call needs approval while the session waits for you', () => {
  assert.deepEqual(resultMark(toolEv(), true, 'waiting for you'), { note: 'needs approval', noteKind: 'needs approval' });
});

test('the newest pending call has no result yet while the session has no result', () => {
  assert.deepEqual(resultMark(toolEv(), true, 'no result'), { note: 'no result yet', noteKind: 'no result' });
});

test('the newest pending call is running otherwise', () => {
  for (const state of ['running', 'busy', 'idle', 'format not recognised', 'weird']) {
    assert.deepEqual(resultMark(toolEv(), true, state), { note: 'running', noteKind: 'running' }, state);
  }
});

test('older pending calls, replies and prompts get no mark', () => {
  for (const state of ['waiting for you', 'no result', 'running']) {
    assert.deepEqual(resultMark(toolEv(), false, state), { note: '', noteKind: '' }, state);
  }
  assert.deepEqual(resultMark({ id: 's', at: NOW, kind: 'said', text: 'hi' }, true, 'running'), { note: '', noteKind: '' });
  assert.deepEqual(resultMark({ id: 'y', at: NOW, kind: 'you', text: 'hi' }, true, 'no result'), { note: '', noteKind: '' });
});

test('finished calls keep ok and failed, whatever the session state', () => {
  for (const state of ['waiting for you', 'no result', 'running']) {
    for (const newest of [true, false]) {
      assert.deepEqual(resultMark(toolEv({ result: { ok: true, output: '', truncated: false } }), newest, state), { note: 'ok', noteKind: 'ok' });
      assert.deepEqual(resultMark(toolEv({ result: { ok: false, output: 'x', truncated: false } }), newest, state), { note: 'failed', noteKind: 'failed' });
    }
  }
});

test('a waiting session never shows no result yet, however old its pending call', () => {
  const m = sample(); // its pending Bash is 50 s old, past the no-result limit
  const status = { pid: 1, sessionId: 's1', cwd: 'c:\git\OrcaScreen', status: 'waiting', alive: true };
  const d = buildDetail({ machineId: 'local', host: 'this PC', sessionId: 's1', model: m, status }, NOW, O);
  assert.equal(d.state, 'waiting for you');
  assert.equal(d.events[0]!.note, 'needs approval');
  for (const e of d.events) assert.notEqual(e.note, 'no result yet');
});

test('detail events say what kind they are', () => {
  const d = buildDetail({ machineId: 'local', host: 'this PC', sessionId: 's1', model: sample() }, NOW, O);
  assert.deepEqual(d.events.map((e) => e.kind), ['tool', 'tool', 'tool', 'you']);
});

test('a detail tab keeps the last view it had when the session leaves the hub', () => {
  const pick = keepLastDetail();
  assert.equal(pick(undefined), undefined, 'nothing yet');
  const a = buildDetail({ machineId: 'local', host: 'this PC', sessionId: 's1', model: sample() }, NOW, O);
  assert.equal(pick(a), a);
  assert.equal(pick(undefined), a, 'gone: the last view again, to repaint a page shown again');
  const b = { ...a, age: '9s' };
  assert.equal(pick(b), b);
  assert.equal(pick(undefined), b);
});
