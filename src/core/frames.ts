/** One line of the collector's output, decoded. Paths and JSON become strings, data stays bytes. */
export type Frame =
  | { type: 'HELLO'; version: number; os: 'posix' | 'windows' }
  | { type: 'CLOCK'; nowMs: number }
  | { type: 'FILE'; path: string; size: number; mtimeMs: number }
  | { type: 'RESET'; path: string }
  | { type: 'DATA'; path: string; offset: number; payload: Uint8Array }
  | { type: 'STATUS'; pid: number; alive: boolean; json: string }
  | { type: 'GONE'; pid: number }
  | { type: 'END' }
  | { type: 'ERR'; message: string };

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const INT = /^\d{1,15}$/;

function bytes(b64: string): Uint8Array {
  if (b64.length % 4 !== 0 || !B64.test(b64)) throw new Error('bad base64');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const utf8 = new TextDecoder('utf-8', { fatal: false });

function text(b64: string): string {
  return utf8.decode(bytes(b64));
}

function int(s: string | undefined): number {
  if (s === undefined || !INT.test(s)) throw new Error('bad number');
  return Number(s);
}

function parseLine(line: string): Frame {
  const f = line.split(' ');
  const want = (n: number): void => {
    if (f.length !== n) throw new Error(`${f[0]} takes ${n - 1} fields`);
  };
  switch (f[0]) {
    case 'HELLO': {
      want(3);
      if (f[2] !== 'posix' && f[2] !== 'windows') throw new Error('unknown os');
      return { type: 'HELLO', version: int(f[1]), os: f[2] };
    }
    case 'CLOCK':
      want(2);
      return { type: 'CLOCK', nowMs: int(f[1]) };
    case 'FILE':
      want(4);
      return { type: 'FILE', path: text(f[1] ?? ''), size: int(f[2]), mtimeMs: int(f[3]) };
    case 'RESET':
      want(2);
      return { type: 'RESET', path: text(f[1] ?? '') };
    case 'DATA':
      want(4);
      return { type: 'DATA', path: text(f[1] ?? ''), offset: int(f[2]), payload: bytes(f[3] ?? '') };
    case 'STATUS': {
      want(4);
      if (f[2] !== '0' && f[2] !== '1') throw new Error('bad alive flag');
      return { type: 'STATUS', pid: int(f[1]), alive: f[2] === '1', json: text(f[3] ?? '') };
    }
    case 'GONE':
      want(2);
      return { type: 'GONE', pid: int(f[1]) };
    case 'END':
      want(1);
      return { type: 'END' };
    case 'ERR':
      want(2);
      return { type: 'ERR', message: text(f[1] ?? '') };
    default:
      throw new Error('unknown frame');
  }
}

/** The longest line kept while waiting for its newline: above the longest valid DATA frame (about 262 KB). */
const MAX_LINE = 300_000;

/**
 * Splits the collector's byte stream into frames. A frame that does not parse becomes an `ERR` frame and the
 * stream continues with the next line. Pure: the caller does the reading.
 */
export class FrameParser {
  private held = '';
  /** True while the rest of an oversize line is being thrown away, up to its newline. */
  private skipping = false;
  private readonly decoder = new TextDecoder('utf-8');

  push(chunk: Uint8Array): Frame[] {
    this.held += this.decoder.decode(chunk, { stream: true });
    const out: Frame[] = [];
    let start = 0;
    for (;;) {
      const nl = this.held.indexOf('\n', start);
      if (nl === -1) break;
      let line = this.held.slice(start, nl);
      start = nl + 1;
      if (this.skipping) {
        this.skipping = false;
        continue;
      }
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') continue;
      try {
        out.push(parseLine(line));
      } catch (e) {
        out.push({ type: 'ERR', message: `bad frame: ${(e as Error).message}` });
      }
    }
    this.held = this.held.slice(start);
    if (this.skipping) {
      this.held = '';
    } else if (this.held.length > MAX_LINE) {
      this.held = '';
      this.skipping = true;
      out.push({ type: 'ERR', message: 'bad frame: line too long' });
    }
    return out;
  }
}
