import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLogLine } from '../../src/core/logLine.ts';
import { SessionModel, toolText } from '../../src/core/session.ts';
import type { Limits, LogRecord } from '../../src/core/types.ts';

const LIMITS: Limits = { maxEvents: 200, maxOutputBytes: 65536 };

const load = (name: string): LogRecord[] =>
  readFileSync(new URL(`../fixtures/logs/${name}`, import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => parseLogLine(l)!);

const model = (id: string, limits: Limits = LIMITS): SessionModel => new SessionModel(id, limits);

const rec = (over: Partial<LogRecord>): LogRecord => ({
  type: 'assistant', at: 1000, isSidechain: false, isMeta: false, isCompactSummary: false, blocks: [], ...over,
});

const toolUse = (id: string, at = 1000, name = 'Bash'): LogRecord =>
  rec({ at, role: 'assistant', uuid: `u-${id}`, blocks: [{ type: 'tool_use', id, name, input: { command: `cmd ${id}` } }] });

const toolRes = (id: string, text: string, isError = false): LogRecord =>
  rec({ type: 'user', role: 'user', blocks: [{ type: 'tool_result', toolUseId: id, text, isError }] });

test('a typed prompt is a you event', () => {
  const m = model('s-basic');
  for (const r of load('basic.jsonl')) m.apply(r);
  const you = m.events().filter((e) => e.kind === 'you');
  assert.equal(you.length, 1);
  assert.equal(you[0]!.text, 'Fix the widget test');
  assert.equal(you[0]!.id, 's-basic:u1');
});

test('none of the meta lines is a you event', () => {
  const m = model('s-meta');
  for (const r of load('meta.jsonl')) m.apply(r);
  assert.equal(m.events().filter((e) => e.kind === 'you').length, 0);
  assert.equal(m.events().length, 0);
});

test('assistant text is a said event', () => {
  const m = model('s-basic');
  for (const r of load('basic.jsonl')) m.apply(r);
  const said = m.events().filter((e) => e.kind === 'said');
  assert.equal(said.length, 1);
  assert.equal(said[0]!.text, 'I will run the tests first.');
});

test('thinking with no text adds nothing', () => {
  const m = model('s');
  m.apply(rec({ role: 'assistant', blocks: [{ type: 'other' }] }));
  m.apply(rec({ role: 'assistant', blocks: [{ type: 'text', text: '' }] }));
  assert.equal(m.events().length, 0);
});

test('a tool_result folds into its tool event', () => {
  const m = model('s-basic');
  for (const r of load('basic.jsonl')) m.apply(r);
  const ev = m.events();
  assert.deepEqual(ev.map((e) => e.kind), ['you', 'said', 'tool']);
  const tool = ev[2]!;
  assert.equal(tool.tool, 'Bash');
  assert.equal(tool.text, 'npm test');
  assert.equal(tool.toolUseId, 'toolu_1');
  assert.deepEqual(tool.result, { ok: true, output: '2 passed', truncated: false });
  assert.equal(m.pendingTool(), undefined);
});

test('an error result is ok:false', () => {
  const m = model('s-err');
  for (const r of load('error.jsonl')) m.apply(r);
  const tool = m.events()[0]!;
  assert.equal(tool.text, '/tmp/missing.txt');
  assert.deepEqual(tool.result, { ok: false, output: 'File does not exist.', truncated: false });
});

test('a tool_use without result is pending', () => {
  const m = model('s');
  m.apply(toolUse('t1'));
  assert.equal(m.pendingTool()?.toolUseId, 't1');
  m.apply(toolRes('t1', 'done'));
  assert.equal(m.pendingTool(), undefined);
});

test('pendingTool is the newest pending main-thread tool', () => {
  const m = model('s');
  m.apply(toolUse('t1'));
  m.apply(toolUse('t2'));
  m.apply(toolUse('t3'), 'helper');
  assert.equal(m.pendingTool()?.toolUseId, 't2');
});

test('keeps only the newest 200 events', () => {
  const m = model('s');
  for (let i = 0; i < 250; i++) m.apply(toolUse(`t${i}`, 1000 + i));
  const ev = m.events();
  assert.equal(ev.length, 200);
  assert.equal(ev[0]!.toolUseId, 't50');
  assert.equal(ev[199]!.toolUseId, 't249');
});

test('output over 64 KB is cut and marked', () => {
  const m = model('s');
  m.apply(toolUse('t1'));
  m.apply(toolRes('t1', 'x'.repeat(70000)));
  const r = m.events()[0]!.result!;
  assert.equal(r.truncated, true);
  assert.ok(r.output.endsWith('… output cut at 64 KB'));
  assert.ok(Buffer.byteLength(r.output) < 65536 + 100);
  assert.ok(r.output.startsWith('x'.repeat(65536)));
});

test('a multi-byte character is never split by the cut', () => {
  const m = model('s');
  m.apply(toolUse('t1'));
  m.apply(toolRes('t1', 'я'.repeat(40000)));
  const r = m.events()[0]!.result!;
  assert.equal(r.truncated, true);
  assert.ok(!r.output.includes('\uFFFD'));
});

test('a result for a tool_use older than the kept events is dropped', () => {
  const m = model('s', { maxEvents: 3, maxOutputBytes: 65536 });
  for (let i = 0; i < 5; i++) m.apply(toolUse(`t${i}`));
  m.apply(toolRes('t0', 'late'));
  assert.equal(m.events().length, 3);
  assert.ok(m.events().every((e) => e.result === undefined));
});

test('subagent events carry agent and the Task description', () => {
  const m = model('s-sub');
  for (const r of load('subagent.jsonl')) m.apply(r);
  const task = m.events()[1]!;
  assert.equal(task.tool, 'Task');
  assert.equal(task.text, 'Survey the modules');
  for (const r of load('subagents/agent-a1.jsonl')) m.apply(r, 'Survey the modules');
  const ev = m.events();
  assert.equal(ev.length, 4);
  assert.equal(ev[2]!.agent, 'Survey the modules');
  assert.equal(ev[2]!.text, '"TODO" in src');
  assert.equal(ev[2]!.result?.output, 'src/a.ts:1: TODO');
  assert.equal(ev[0]!.agent, undefined);
  assert.equal(task.agent, undefined);
});

test('latestSubagentEvent and pendingSubagentTool', () => {
  const m = model('s-sub');
  assert.equal(m.latestSubagentEvent(), undefined);
  assert.equal(m.pendingSubagentTool(), undefined);
  for (const r of load('subagent.jsonl')) m.apply(r);
  assert.equal(m.pendingTool()?.toolUseId, 'toolu_task1');
  assert.equal(m.latestSubagentEvent(), undefined);
  for (const r of load('subagents/agent-a1.jsonl')) m.apply(r, 'Survey the modules');
  assert.equal(m.latestSubagentEvent()?.toolUseId, 'toolu_sub2');
  assert.equal(m.pendingSubagentTool()?.toolUseId, 'toolu_sub2');
  assert.equal(m.pendingTool()?.toolUseId, 'toolu_task1');
});

test('title comes from ai-title', () => {
  const m = model('s-basic');
  for (const r of load('basic.jsonl')) m.apply(r);
  assert.equal(m.title, 'Fix the widget test');
  assert.equal(m.cwd, 'C:\\work\\demo app');
  assert.equal(m.branch, 'main');
  assert.equal(m.version, '2.1.0');
  assert.equal(m.lastEventAt, Date.parse('2026-12-09T10:00:05.000Z'));
});

test('bad lines are counted, not thrown', () => {
  const m = model('s');
  const bad = parseLogLine('not json');
  assert.equal(bad, null);
  m.noteBadLine();
  m.apply(toolUse('t1'));
  assert.equal(m.badLines, 1);
  assert.equal(m.goodLines, 1);
});

test('recentBadRatio looks at the last 20 lines', () => {
  const m = model('s');
  assert.equal(m.recentBadRatio(), 0);
  for (let i = 0; i < 30; i++) m.apply(toolUse(`g${i}`));
  for (let i = 0; i < 5; i++) m.noteBadLine();
  assert.equal(m.recentBadRatio(), 5 / 20);
  for (let i = 0; i < 20; i++) m.noteBadLine();
  assert.equal(m.recentBadRatio(), 1);
  assert.equal(m.badLines, 25);
  assert.equal(m.goodLines, 30);
});

test('toolText gives one line per tool', () => {
  assert.equal(toolText('Bash', { command: 'ls' }), 'ls');
  assert.equal(toolText('Read', { file_path: 'a.ts' }), 'a.ts');
  assert.equal(toolText('Edit', { file_path: 'b.ts' }), 'b.ts');
  assert.equal(toolText('Write', { file_path: 'c.ts' }), 'c.ts');
  assert.equal(toolText('Grep', { pattern: 'x', path: 'src' }), '"x" in src');
  assert.equal(toolText('Task', { description: 'd' }), 'd');
  assert.equal(toolText('Agent', { description: 'e' }), 'e');
  assert.equal(toolText('Other', { a: 1 }), '{"a":1}');
  assert.equal(toolText('Other', { a: 'x'.repeat(300) }).length, 200);
  assert.equal(toolText('Bash', null), '');
  assert.equal(toolText('Other', null), 'null');
});

test('a typed prompt with an image is a you event', () => {
  const m = model('s-img');
  for (const r of load('image.jsonl')) m.apply(r);
  const ev = m.events();
  assert.equal(ev.length, 1);
  assert.equal(ev[0]!.kind, 'you');
  assert.equal(ev[0]!.text, 'What is in this picture?');
});

test('a sidechain record leaves cwd and branch alone', () => {
  const m = model('s');
  m.apply(rec({ role: 'assistant', cwd: '/main', gitBranch: 'main', blocks: [{ type: 'text', text: 'hi' }] }));
  m.apply(rec({ role: 'assistant', isSidechain: true, cwd: '/other', gitBranch: 'side', blocks: [{ type: 'text', text: 'yo' }] }));
  assert.equal(m.cwd, '/main');
  assert.equal(m.branch, 'main');
});

test('ai-title does not move lastEventAt', () => {
  const m = model('s');
  m.apply(rec({ role: 'assistant', at: 1000, blocks: [{ type: 'text', text: 'hi' }] }));
  m.apply(rec({ type: 'ai-title', at: 9000, aiTitle: 'T' }));
  assert.equal(m.lastEventAt, 1000);
  assert.equal(m.title, 'T');
});

test('events are kept in time order whatever order their lines arrive in', () => {
  const m = model('s-order');
  m.apply(toolUse('b', 3000));
  m.apply(toolUse('a', 1000), 'agent-x');
  m.apply(toolUse('c', 2000));
  m.apply(toolUse('d', 3000));
  assert.deepEqual(m.events().map((e) => e.toolUseId), ['a', 'c', 'b', 'd']);
  assert.equal(m.pendingTool()?.toolUseId, 'd');
});

test('dropEvents removes the matching events and their tool calls', () => {
  const m = model('s-drop');
  m.apply(toolUse('a', 1000));
  m.apply(toolUse('b', 2000), 'agent-x');
  m.dropEvents((e) => e.agent === undefined);
  assert.deepEqual(m.events().map((e) => e.toolUseId), ['b']);
  m.apply(toolRes('a', 'late'));
  assert.equal(m.events().length, 1);
  assert.equal(m.pendingTool(), undefined);
});
