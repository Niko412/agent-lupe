import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameParser } from '../../src/core/frames.ts';
import type { Frame } from '../../src/core/frames.ts';
import { FileCursor } from '../../src/core/cursor.ts';

const enc = new TextEncoder();
const b64 = (s: string | Uint8Array): string => Buffer.from(typeof s === 'string' ? enc.encode(s) : s).toString('base64');
const parse = (text: string): Frame[] => new FrameParser().push(enc.encode(text));

test('every frame type round-trips', () => {
  const payload = new Uint8Array([0, 1, 2, 250, 255]);
  const text =
    'HELLO 1 posix\nHELLO 1 windows\nCLOCK 1700000000000\n' +
    `FILE ${b64('/h/a b/x.jsonl')} 42 1699999999000\nRESET ${b64('/h/x.jsonl')}\n` +
    `DATA ${b64('/h/x.jsonl')} 7 ${b64(payload)}\nSTATUS 123 1 ${b64('{"pid":123}')}\nSTATUS 5 0 ${b64('{}')}\n` +
    `GONE 123\nEND\nERR ${b64('boom')}\n`;
  assert.deepEqual(parse(text), [
    { type: 'HELLO', version: 1, os: 'posix' },
    { type: 'HELLO', version: 1, os: 'windows' },
    { type: 'CLOCK', nowMs: 1700000000000 },
    { type: 'FILE', path: '/h/a b/x.jsonl', size: 42, mtimeMs: 1699999999000 },
    { type: 'RESET', path: '/h/x.jsonl' },
    { type: 'DATA', path: '/h/x.jsonl', offset: 7, payload },
    { type: 'STATUS', pid: 123, alive: true, json: '{"pid":123}' },
    { type: 'STATUS', pid: 5, alive: false, json: '{}' },
    { type: 'GONE', pid: 123 },
    { type: 'END' },
    { type: 'ERR', message: 'boom' },
  ]);
});

test('a frame split across pushes', () => {
  const p = new FrameParser();
  const line = `FILE ${b64('/h/x.jsonl')} 9 100\r\nEND\n`;
  const bytes = enc.encode(line);
  const out: Frame[] = [];
  for (let i = 0; i < bytes.length; i += 5) out.push(...p.push(bytes.subarray(i, i + 5)));
  assert.deepEqual(out, [{ type: 'FILE', path: '/h/x.jsonl', size: 9, mtimeMs: 100 }, { type: 'END' }]);
});

test('DATA chunks split a line', () => {
  const full = enc.encode('{"a":"привет 🚀"}\n{"b":2}\n');
  const cut = 9; // inside the multi-byte text
  const frames = parse(
    `DATA ${b64('/x')} 0 ${b64(full.subarray(0, cut))}\nDATA ${b64('/x')} ${cut} ${b64(full.subarray(cut))}\n`,
  );
  const cursor = new FileCursor({ tailBytes: 2_097_152, maxLineBytes: 4_194_304 });
  const lines: string[] = [];
  let first = true;
  for (const f of frames) {
    assert.equal(f.type, 'DATA');
    if (f.type !== 'DATA') continue;
    if (first) cursor.begin(f.offset);
    first = false;
    lines.push(...cursor.feed(f.payload));
  }
  assert.deepEqual(lines, ['{"a":"привет 🚀"}', '{"b":2}']);
});

test('bad frames become ERR, the stream continues', () => {
  const out = parse(`NOPE 1\nCLOCK abc\nFILE !!!! 1 2\nDATA ${b64('/x')} 0\nSTATUS 1 2 ${b64('{}')}\nEND extra\nCLOCK 5\n`);
  assert.equal(out.length, 7);
  for (const f of out.slice(0, 6)) assert.equal(f.type, 'ERR');
  assert.deepEqual(out[6], { type: 'CLOCK', nowMs: 5 });
});

test('a line with no newline is cut off, reported once, and the stream resyncs at the next newline', () => {
  const p = new FrameParser();
  const out: Frame[] = [];
  for (let i = 0; i < 20; i++) out.push(...p.push(enc.encode('x'.repeat(100_000))));
  assert.deepEqual(out, [{ type: 'ERR', message: 'bad frame: line too long' }]);
  assert.deepEqual(p.push(enc.encode('tail of the long line\nCLOCK 7\n')), [{ type: 'CLOCK', nowMs: 7 }]);
});
