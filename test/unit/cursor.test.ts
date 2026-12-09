import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileCursor } from '../../src/core/cursor.ts';

const enc = new TextEncoder();
const mk = (tailBytes = 2_097_152, maxLineBytes = 4_194_304) => new FileCursor({ tailBytes, maxLineBytes });

test('first sight starts 2 MB from the end', () => {
  const c = mk();
  assert.deepEqual(c.plan(10_000_000), { start: 10_000_000 - 2_097_152, reset: false });
  assert.equal(c.offset, 10_000_000 - 2_097_152);
});

test('small files start at 0', () => {
  const c = mk();
  assert.deepEqual(c.plan(500), { start: 0, reset: false });
  assert.deepEqual(c.feed(enc.encode('a\nb\n')), ['a', 'b']);
  assert.equal(c.offset, 4);
  assert.deepEqual(c.plan(10), { start: 4, reset: false });
});

test('partial line waits for its newline', () => {
  const c = mk();
  c.plan(0);
  assert.deepEqual(c.feed(enc.encode('{"a":1}\n{"b"')), ['{"a":1}']);
  assert.deepEqual(c.feed(enc.encode(':2}\n')), ['{"b":2}']);
});

test('multibyte character split across chunks', () => {
  const bytes = enc.encode('привет 🚀\n');
  for (let cut = 1; cut < bytes.length; cut++) {
    const c = mk();
    c.plan(0);
    const out = [...c.feed(bytes.subarray(0, cut)), ...c.feed(bytes.subarray(cut))];
    assert.deepEqual(out, ['привет 🚀'], `cut at ${cut}`);
  }
});

test('a line over 4 MB is skipped and reading continues', () => {
  const c = mk(100, 10);
  c.plan(0);
  assert.deepEqual(c.feed(enc.encode('ok\n' + 'x'.repeat(8))), ['ok']);
  assert.deepEqual(c.feed(enc.encode('x'.repeat(8))), []); // now over the limit while unfinished
  assert.deepEqual(c.feed(enc.encode('xx\nnext\n')), ['next']);
  assert.deepEqual(c.feed(enc.encode('y'.repeat(11) + '\nafter\n')), ['after']); // complete oversize line
});

test('a file that shrinks resets', () => {
  const c = mk(100, 1000);
  c.plan(50);
  c.feed(enc.encode('a\nb'));
  assert.deepEqual(c.plan(1000), { start: 3, reset: false });
  assert.deepEqual(c.plan(2), { start: 0, reset: true });
  assert.equal(c.offset, 0);
  assert.deepEqual(c.feed(enc.encode('z\n')), ['z']); // held "b" was forgotten
  assert.deepEqual(c.plan(5000), { start: 2, reset: false });
  const d = mk(100, 1000);
  d.plan(50);
  d.feed(new Uint8Array(50));
  assert.deepEqual(d.plan(300), { start: 50, reset: false });
  assert.deepEqual(d.plan(40), { start: 0, reset: true });
  const e = mk(100, 1000);
  e.plan(500);
  e.feed(new Uint8Array(100));
  assert.deepEqual(e.plan(300), { start: 200, reset: true });
});

test('a start mid-file drops the first partial line', () => {
  const c = mk(10, 1000);
  assert.deepEqual(c.plan(100), { start: 90, reset: false });
  assert.deepEqual(c.feed(enc.encode('rtial line\nfull\n')), ['full']);
});

test('begin(offset > 0) drops the first partial line, even across chunks; begin(0) keeps it', () => {
  const c = mk();
  c.begin(5);
  assert.equal(c.offset, 5);
  assert.deepEqual(c.feed(enc.encode('par')), []);
  assert.deepEqual(c.feed(enc.encode('tial\nfull\nhalf')), ['full']);
  c.begin(0);
  assert.deepEqual(c.feed(enc.encode('first\n')), ['first']);
  c.feed(enc.encode('held'));
  c.begin(0);
  assert.deepEqual(c.feed(enc.encode('new\n')), ['new']); // held bytes reset
});
