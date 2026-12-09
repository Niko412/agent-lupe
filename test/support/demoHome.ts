// Makes the demo home (test/fixtures/demo-home/.claude) live: a copy in a new temp folder with every timestamp
// shifted so the newest is now (gaps kept), file times to match, and each status file renamed to the pid of a
// harmless placeholder process, so it reads as live. Test and development use only; never shipped, never touches
// the real ~/.claude.
//
// For an F5 check: `npm run demo-home`, then start the Extension Development Host with the printed
// CLAUDE_CONFIG_DIR. Ctrl+C stops the placeholders and removes the copy.

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'demo-home', '.claude');

export interface DemoHome {
  configDir: string;
  dispose(): Promise<void>;
}

function files(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

const isLog = (f: string): boolean => f.endsWith('.jsonl');
const isStatus = (f: string): boolean => path.basename(path.dirname(f)) === 'sessions' && /^\d+\.json$/.test(path.basename(f));

function newest(all: string[]): number {
  let max = 0;
  for (const f of all) {
    const text = fs.readFileSync(f, 'utf8');
    if (isLog(f)) {
      for (const line of text.split('\n')) {
        if (line === '') continue;
        const t = (JSON.parse(line) as { timestamp?: unknown }).timestamp;
        if (typeof t === 'string') max = Math.max(max, Date.parse(t));
      }
    } else if (isStatus(f)) {
      const t = (JSON.parse(text) as { statusUpdatedAt?: unknown }).statusUpdatedAt;
      if (typeof t === 'number') max = Math.max(max, t);
    }
  }
  return max;
}

function placeholder(): Promise<ChildProcess & { pid: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', shell: false });
    child.once('error', reject);
    child.once('spawn', () => resolve(child as ChildProcess & { pid: number }));
  });
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.kill();
  });
}

export async function materialiseDemoHome(o: { now?: number } = {}): Promise<DemoHome> {
  const now = o.now ?? Date.now();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lupe-demo-'));
  const configDir = path.join(root, '.claude');
  const children: ChildProcess[] = [];
  const dispose = async (): Promise<void> => {
    await Promise.all(children.map(stop));
    fs.rmSync(root, { recursive: true, force: true });
  };
  try {
    fs.cpSync(FIXTURE, configDir, { recursive: true });
    const all = files(configDir);
    const shift = now - newest(all);
    const touch = (f: string, at: number): void => fs.utimesSync(f, new Date(at), new Date(at));

    for (const f of all.filter(isLog)) {
      let last = 0;
      const lines = fs.readFileSync(f, 'utf8').split('\n').map((line) => {
        if (line === '') return line;
        const rec = JSON.parse(line) as { timestamp?: unknown };
        if (typeof rec.timestamp !== 'string') return line;
        const at = Date.parse(rec.timestamp) + shift;
        last = Math.max(last, at);
        return JSON.stringify({ ...rec, timestamp: new Date(at).toISOString() });
      });
      fs.writeFileSync(f, lines.join('\n'));
      touch(f, last > 0 ? last : now);
    }

    for (const f of all.filter(isStatus)) {
      const rec = JSON.parse(fs.readFileSync(f, 'utf8')) as { pid?: number; statusUpdatedAt?: unknown };
      const child = await placeholder();
      children.push(child);
      const at = typeof rec.statusUpdatedAt === 'number' ? rec.statusUpdatedAt + shift : now;
      const out = path.join(path.dirname(f), `${child.pid}.json`);
      fs.rmSync(f);
      fs.writeFileSync(out, JSON.stringify({ ...rec, pid: child.pid, statusUpdatedAt: at }, null, 2) + '\n');
      touch(out, at);
    }
  } catch (e) {
    await dispose();
    throw e;
  }
  return { configDir, dispose };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const home = await materialiseDemoHome();
  console.log(`CLAUDE_CONFIG_DIR=${home.configDir}`);
  console.log('Start the Extension Development Host with that variable set. Ctrl+C removes the copy.');
  const quit = (): void => void home.dispose().then(() => process.exit(0));
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  setInterval(() => undefined, 1e9);
}
