import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLogLine } from '../../src/core/logLine.ts';

const lines = (name: string): string[] =>
  readFileSync(new URL(`../fixtures/logs/${name}`, import.meta.url), 'utf8').split('\n').filter((l) => l.trim() !== '');

test('parses user and assistant lines with their blocks', () => {
  const l = lines('basic.jsonl');
  const user = parseLogLine(l[1]!)!;
  assert.equal(user.type, 'user');
  assert.equal(user.role, 'user');
  assert.equal(user.sessionId, 's-basic');
  assert.equal(user.cwd, 'C:\\work\\demo app');
  assert.equal(user.gitBranch, 'main');
  assert.equal(user.version, '2.1.0');
  assert.equal(user.at, Date.parse('2026-12-09T10:00:00.000Z'));
  assert.equal(user.isSidechain, false);
  assert.equal(user.isMeta, false);
  assert.equal(user.isCompactSummary, false);
  assert.deepEqual(user.blocks, [{ type: 'text', text: 'Fix the widget test' }]);
  const asst = parseLogLine(l[4]!)!;
  assert.equal(asst.role, 'assistant');
  assert.deepEqual(asst.blocks, [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }]);
  const res = parseLogLine(l[6]!)!;
  assert.deepEqual(res.blocks, [{ type: 'tool_result', toolUseId: 'toolu_1', text: '2 passed', isError: false }]);
});

test('reads array tool_result content and the error flag', () => {
  const rec = parseLogLine(lines('error.jsonl')[1]!)!;
  assert.deepEqual(rec.blocks, [{ type: 'tool_result', toolUseId: 'toolu_e1', text: 'File does not exist.', isError: true }]);
});

test('reads isMeta, isCompactSummary and isSidechain', () => {
  const m = lines('meta.jsonl').map((l) => parseLogLine(l)!);
  assert.equal(m[0]!.isMeta, true);
  assert.equal(m[2]!.isCompactSummary, true);
  assert.equal(parseLogLine(lines('subagent.jsonl')[1]!)!.isSidechain, false);
  assert.equal(parseLogLine(lines('subagents/agent-a1.jsonl')[0]!)!.isSidechain, true);
});

test('returns null for invalid JSON', () => {
  assert.equal(parseLogLine('{"type":"user"'), null);
  assert.equal(parseLogLine(''), null);
  assert.equal(parseLogLine('[1,2]'), null);
  assert.equal(parseLogLine('{"foo":1}'), null);
});

test('keeps ai-title', () => {
  const rec = parseLogLine(lines('basic.jsonl')[2]!)!;
  assert.equal(rec.type, 'ai-title');
  assert.equal(rec.aiTitle, 'Fix the widget test');
  assert.equal(rec.role, undefined);
  assert.deepEqual(rec.blocks, []);
});

test('ignores unknown block types as other', () => {
  const rec = parseLogLine(
    '{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":""},{"type":"weird","x":1},"str",null]}}',
  )!;
  assert.deepEqual(rec.blocks, [{ type: 'other' }, { type: 'other' }, { type: 'other' }, { type: 'other' }]);
});

test('an attachment line parses as a record without blocks', () => {
  const rec = parseLogLine(lines('basic.jsonl')[5]!)!;
  assert.equal(rec.type, 'attachment');
  assert.deepEqual(rec.blocks, []);
});
