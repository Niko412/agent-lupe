import * as fs from 'node:fs';
import * as path from 'node:path';

export interface CollectorParams {
  windowMinutes: number;
  tailBytes: number;
  maxLineBytes: number;
  intervalSec: number;
  excludeSlugs: string[];
}

const SLUG = /^[A-Za-z0-9-]+$/;

declare const __dirname: string | undefined;

/** Where the scripts live: next to the bundle (`dist/remote`) when packaged, else `remote/` under the working folder. */
function defaultRemoteDir(): string {
  return typeof __dirname === 'string' ? path.join(__dirname, 'remote') : path.join(process.cwd(), 'remote');
}

function posint(name: string, n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

/** The collector script for one OS, with its parameters written as a header. Throws on an unsafe slug or number. */
export function buildCollector(os: 'posix' | 'windows', p: CollectorParams, remoteDir: string = defaultRemoteDir()): string {
  for (const s of p.excludeSlugs) {
    if (!SLUG.test(s)) throw new Error('invalid slug');
  }
  const window = posint('windowMinutes', p.windowMinutes);
  const tail = posint('tailBytes', p.tailBytes);
  const maxLine = posint('maxLineBytes', p.maxLineBytes);
  const interval = String(p.intervalSec);
  if (!/^\d+(\.\d+)?$/.test(interval) || Number(interval) <= 0) throw new Error('intervalSec must be a positive number');
  const body = fs.readFileSync(path.join(remoteDir, os === 'posix' ? 'collect.sh' : 'collect.ps1'), 'utf8');
  if (os === 'posix') {
    return (
      `AL_WINDOW=${window}\nAL_TAIL=${tail}\nAL_MAXLINE=${maxLine}\nAL_INTERVAL=${interval}\n` +
      `AL_EXCLUDE='${p.excludeSlugs.join(' ')}'\n${body}`
    );
  }
  const list = p.excludeSlugs.map((s) => `'${s}'`).join(',');
  return (
    `$AL_WINDOW = ${window}\n$AL_TAIL = ${tail}\n$AL_MAXLINE = ${maxLine}\n$AL_INTERVAL = ${interval}\n` +
    `$AL_EXCLUDE = @(${list})\n${body}`
  );
}
