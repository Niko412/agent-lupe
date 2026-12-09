import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AlertTracker } from '../../src/core/alerts.ts';
import type { AlertRow } from '../../src/core/alerts.ts';

const row = (key: string, state: string, extra: Partial<AlertRow> = {}): AlertRow => ({
  key,
  state,
  title: `title ${key}`,
  machine: 'this PC',
  action: 'Bash · npm publish',
  ...extra,
});

test('entering waiting alerts once', () => {
  const t = new AlertTracker();
  assert.deepEqual(t.update([row('a', 'busy')], 'waiting'), []);
  const out = t.update([row('a', 'waiting for you', { title: 'Release', machine: 'ubuntu-ci-2' })], 'waiting');
  assert.deepEqual(out, [
    { keys: ['a'], message: 'Agent Lupe: Release on ubuntu-ci-2 is waiting for you · Bash · npm publish', detail: 'Bash · npm publish' },
  ]);
});

test('staying waiting does not alert again', () => {
  const t = new AlertTracker();
  t.update([row('a', 'busy')], 'waiting');
  assert.equal(t.update([row('a', 'waiting for you')], 'waiting').length, 1);
  assert.deepEqual(t.update([row('a', 'waiting for you')], 'waiting'), []);
  assert.deepEqual(t.update([row('a', 'waiting for you')], 'waiting'), []);
});

test('leaving and re-entering alerts again', () => {
  const t = new AlertTracker();
  assert.equal(t.update([row('a', 'waiting for you')], 'waiting').length, 1);
  assert.deepEqual(t.update([row('a', 'running')], 'waiting'), []);
  const again = t.update([row('a', 'waiting for you')], 'waiting');
  assert.equal(again.length, 1);
  assert.deepEqual(again[0]!.keys, ['a']);
});

test('several entries give one combined alert', () => {
  const t = new AlertTracker();
  t.update([row('a', 'busy'), row('b', 'idle'), row('c', 'running')], 'waiting');
  const out = t.update([row('a', 'waiting for you'), row('b', 'waiting for you'), row('c', 'waiting for you')], 'waiting');
  assert.equal(out.length, 1);
  assert.deepEqual(out[0]!.keys, ['a', 'b', 'c']);
  assert.equal(out[0]!.message, 'Agent Lupe: 3 agents are waiting for you');
});

test('sessions already waiting at start alert together', () => {
  const t = new AlertTracker();
  const out = t.update([row('a', 'waiting for you'), row('b', 'idle'), row('c', 'waiting for you')], 'waiting');
  assert.equal(out.length, 1);
  assert.deepEqual(out[0]!.keys, ['a', 'c']);
  assert.equal(out[0]!.message, 'Agent Lupe: 2 agents are waiting for you');
  assert.deepEqual(t.update([row('a', 'waiting for you'), row('c', 'waiting for you')], 'waiting'), []);
});

test('no result alerts only in waitingAndNoResult', () => {
  const quiet = new AlertTracker();
  quiet.update([row('a', 'running')], 'waiting');
  assert.deepEqual(quiet.update([row('a', 'no result')], 'waiting'), []);

  const loud = new AlertTracker();
  loud.update([row('a', 'running')], 'waitingAndNoResult');
  const out = loud.update([row('a', 'no result', { title: 'Build', age: '30s' })], 'waitingAndNoResult');
  assert.equal(out.length, 1);
  assert.equal(out[0]!.message, 'Agent Lupe: Build on this PC has had no result for 30s · Bash · npm publish');
  assert.equal(loud.update([row('a', 'waiting for you')], 'waitingAndNoResult').length, 1);
});

test('off never alerts', () => {
  const t = new AlertTracker();
  assert.deepEqual(t.update([row('a', 'waiting for you')], 'off'), []);
  assert.deepEqual(t.update([row('a', 'running')], 'off'), []);
  assert.deepEqual(t.update([row('a', 'waiting for you'), row('b', 'no result')], 'off'), []);
  // switching notifications on does not announce what was already waiting while they were off
  assert.deepEqual(t.update([row('a', 'waiting for you')], 'waiting'), []);
});

test('unwatched or disconnected sessions never alert', () => {
  const t = new AlertTracker();
  assert.equal(t.update([row('a', 'waiting for you')], 'waiting').length, 1);
  // the hub stops passing a session once its project is unwatched or its machine disconnected
  assert.deepEqual(t.update([], 'waiting'), []);
  assert.deepEqual(t.update([row('b', 'idle')], 'waiting'), []);
  // when it is passed again (watched or connected again) and is waiting, it is announced once more
  assert.equal(t.update([row('a', 'waiting for you'), row('b', 'idle')], 'waiting').length, 1);
});

test('a session with no pending action has no action in its message', () => {
  const t = new AlertTracker();
  const out = t.update([row('a', 'waiting for you', { title: 'Release', action: '' })], 'waiting');
  assert.equal(out[0]!.message, 'Agent Lupe: Release on this PC is waiting for you');
});

const LINKISH = /\[|\]|\(|\)|command:|https?:/i;

test('link syntax in a title, machine or action never reaches the message', () => {
  const t = new AlertTracker();
  const out = t.update(
    [
      row('a', 'waiting for you', {
        title: 'Fix [x](command:workbench.action.terminal.sendSequence)',
        machine: 'box[1](command:foo)',
        action: 'Bash · echo "[click](command:foo)" && curl https://example.invalid/x',
      }),
    ],
    'waiting',
  );
  assert.equal(out.length, 1);
  assert.ok(!LINKISH.test(out[0]!.message), out[0]!.message);
  assert.ok(!LINKISH.test(out[0]!.detail), out[0]!.detail);
  assert.match(out[0]!.message, /^Agent Lupe: Fix .x..command∶workbench/);

  const many = new AlertTracker().update(
    [row('a', 'waiting for you', { title: '[a](command:x)' }), row('b', 'waiting for you', { title: '[b](https://x)' })],
    'waiting',
  );
  assert.ok(!LINKISH.test(many[0]!.message + many[0]!.detail), many[0]!.detail);
});

test('a long title or action is cut to one short line', () => {
  const t = new AlertTracker();
  const heredoc = `Bash · cat > big.txt <<'EOF'\n${'line of text\n'.repeat(400)}EOF`;
  assert.ok(heredoc.length > 5000);
  const out = t.update([row('a', 'waiting for you', { title: 'T'.repeat(5000), action: heredoc })], 'waiting');
  const m = out[0]!.message;
  assert.ok(!m.includes('\n'));
  assert.ok(m.length <= 210, `message is ${m.length} characters`);
  assert.match(m, /^Agent Lupe: T{79}… on this PC is waiting for you · Bash · cat > big\.txt <<'EOF' line of text/);
  assert.ok(m.endsWith('…'));
  assert.ok(out[0]!.detail.length <= 80);
});
