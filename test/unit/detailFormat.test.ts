import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collapseOutput, collapseReply } from '../../src/webview/detail.ts';

test('short replies are not cut', () => {
  const text = 'Tests pass. Publishing the package needs your approval.';
  assert.deepEqual(collapseReply(text), { shown: text, cut: false });
  const exact = 'x'.repeat(260);
  assert.deepEqual(collapseReply(exact), { shown: exact, cut: false });
});

test('a long reply is cut at a word with …', () => {
  const words = 'alpha beta gamma delta '.repeat(20); // 460 characters
  const r = collapseReply(words);
  assert.equal(r.cut, true);
  assert.ok(r.shown.endsWith(' …'), r.shown);
  const body = r.shown.slice(0, -2);
  assert.ok(body.length <= 260, String(body.length));
  assert.ok(words.startsWith(body), 'the shown text is the start of the reply');
  assert.ok(!/\s$/.test(body), 'no trailing space before the mark');
  // It ends at a whole word: the reply continues with whitespace right after it.
  assert.match(words.slice(body.length), /^\s/);
  assert.equal(collapseReply('one two three four', 10).shown, 'one two …');
});

test('a long reply with no space is cut at the limit, never inside a surrogate pair', () => {
  assert.deepEqual(collapseReply('y'.repeat(300)), { shown: `${'y'.repeat(260)} …`, cut: true });
  const emoji = `${'z'.repeat(259)}😀${'z'.repeat(40)}`;
  assert.equal(collapseReply(emoji).shown, `${'z'.repeat(259)} …`);
});

test('output of 4 lines is not cut', () => {
  const out = 'one\ntwo\nthree\nfour';
  assert.deepEqual(collapseOutput(out), { shown: out, total: 4, cut: false });
  assert.deepEqual(collapseOutput(`${out}\n`), { shown: out, total: 4, cut: false });
  assert.deepEqual(collapseOutput('(188 lines read)'), { shown: '(188 lines read)', total: 1, cut: false });
});

test('long output shows its last 4 lines and the total', () => {
  const out = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'Failed!  - Failed: 2, Passed: 36'].join('\n');
  assert.deepEqual(collapseOutput(`${out}\n`), {
    shown: 'l4\nl5\nl6\nFailed!  - Failed: 2, Passed: 36',
    total: 7,
    cut: true,
  });
  assert.equal(collapseOutput(out, 2).shown, 'l6\nFailed!  - Failed: 2, Passed: 36');
});
