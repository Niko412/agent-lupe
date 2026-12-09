import * as fsp from 'node:fs/promises';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FileCursor } from '../core/cursor.ts';
import { parseStatusFile } from '../core/status.ts';
import type { StatusRecord } from '../core/status.ts';

export interface SourceEvents {
  line(file: string, line: string): void;
  reset(file: string): void;
  status(rec: StatusRecord): void;
  statusGone(pid: number): void;
  clock(nowMs: number): void;
  state(s: { kind: 'connected' | 'connecting' | 'unreachable'; reason?: string; retryInSec?: number }): void;
}

/** The read-only file operations LocalSource uses; injectable so tests can see what is opened. */
export interface ReadOnlyFs {
  open(file: string, flags: 'r'): Promise<fsp.FileHandle>;
  readdir(dir: string): Promise<string[]>;
  stat(file: string): Promise<{ size: number; mtimeMs: number }>;
}

export interface LocalSourceOptions {
  configDir: string;
  windowMinutes: number;
  excludeSlugs: () => Set<string>;
  events: SourceEvents;
  pollMs?: number;
  /** Minimum time between two scans started by file-watch events (default 300 ms); the poll is not throttled. */
  minGapMs?: number;
  fs?: ReadOnlyFs;
}

const TAIL_BYTES = 2_097_152;
const MAX_LINE_BYTES = 4_194_304;
const READ_CHUNK = 262_144;
const STATUS_NAME = /^\d+\.json$/;

const realFs: ReadOnlyFs = {
  open: (file, flags) => fsp.open(file, flags),
  readdir: (dir) => fsp.readdir(dir),
  stat: (file) => fsp.stat(file),
};

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function listOrEmpty(f: ReadOnlyFs, dir: string): Promise<string[]> {
  try {
    return await f.readdir(dir);
  } catch {
    return [];
  }
}

export class LocalSource {
  private readonly fsx: ReadOnlyFs;
  private readonly cursors = new Map<string, FileCursor>();
  private readonly statuses = new Map<number, { text: string; alive: boolean }>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private watcher: fs.FSWatcher | undefined;
  private running = false;
  private again = false;
  private lastScanAt = 0;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;

  private readonly o: LocalSourceOptions;

  constructor(o: LocalSourceOptions) {
    this.o = o;
    this.fsx = o.fs ?? realFs;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.o.events.state({ kind: 'connected' });
    this.timer = setInterval(() => void this.tick(), this.o.pollMs ?? 3000);
    this.timer.unref();
    try {
      this.watcher = fs.watch(this.o.configDir, { recursive: true }, () => this.requestScan());
      this.watcher.on('error', () => undefined);
      this.watcher.unref();
    } catch {
      // Watching is an optimisation; the poll is the reliable path.
    }
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    if (this.pending !== undefined) clearTimeout(this.pending);
    this.pending = undefined;
    try {
      this.watcher?.close();
    } catch {
      // already closed
    }
    this.watcher = undefined;
  }

  /** A watch event asks for a scan; bursts coalesce into one scan per minimum gap. */
  private requestScan(): void {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.pending !== undefined) return;
    const wait = Math.max(0, this.lastScanAt + (this.o.minGapMs ?? 300) - Date.now());
    this.pending = setTimeout(() => {
      this.pending = undefined;
      void this.tick();
    }, wait);
    this.pending.unref();
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.running) return;
    this.running = true;
    this.again = false;
    this.lastScanAt = Date.now();
    try {
      await this.scan();
    } catch {
      // a failed scan is retried at the next poll
    } finally {
      this.running = false;
    }
    if (this.again) this.requestScan();
  }

  private async scan(): Promise<void> {
    const ev = this.o.events;
    const now = Date.now();
    ev.clock(now);
    await this.scanStatus();
    const cutoff = now - this.o.windowMinutes * 60_000;
    const exclude = this.o.excludeSlugs();
    const projects = path.join(this.o.configDir, 'projects');
    for (const slug of await listOrEmpty(this.fsx, projects)) {
      if (this.stopped) return;
      if (exclude.has(slug)) continue;
      const slugDir = path.join(projects, slug);
      for (const name of await listOrEmpty(this.fsx, slugDir)) {
        if (name.endsWith('.jsonl')) {
          await this.readLog(path.join(slugDir, name), cutoff);
        } else if (!name.includes('.')) {
          const subDir = path.join(slugDir, name, 'subagents');
          for (const sub of await listOrEmpty(this.fsx, subDir)) {
            if (sub.startsWith('agent-') && sub.endsWith('.jsonl')) await this.readLog(path.join(subDir, sub), cutoff);
          }
        }
      }
    }
  }

  private async scanStatus(): Promise<void> {
    const dir = path.join(this.o.configDir, 'sessions');
    const seen = new Set<number>();
    for (const name of await listOrEmpty(this.fsx, dir)) {
      if (!STATUS_NAME.test(name)) continue;
      const text = await this.readSmall(path.join(dir, name));
      if (text === undefined) continue;
      const pid = Number(name.slice(0, -5));
      const alive = isAlive(pid);
      const rec = parseStatusFile(name, text, alive);
      if (rec === null) continue;
      seen.add(pid);
      const prev = this.statuses.get(pid);
      if (prev !== undefined && prev.text === text && prev.alive === alive) continue;
      this.statuses.set(pid, { text, alive });
      this.o.events.status(rec);
    }
    for (const pid of [...this.statuses.keys()]) {
      if (!seen.has(pid)) {
        this.statuses.delete(pid);
        this.o.events.statusGone(pid);
      }
    }
  }

  private async readSmall(file: string): Promise<string | undefined> {
    let fh: fsp.FileHandle | undefined;
    try {
      fh = await this.fsx.open(file, 'r');
      const buf = Buffer.alloc(65_536);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } catch {
      return undefined;
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }

  private async readLog(file: string, cutoff: number): Promise<void> {
    let st: { size: number; mtimeMs: number };
    try {
      st = await this.fsx.stat(file);
    } catch {
      return;
    }
    let cursor = this.cursors.get(file);
    if (cursor === undefined) {
      if (st.mtimeMs < cutoff) return;
      cursor = new FileCursor({ tailBytes: TAIL_BYTES, maxLineBytes: MAX_LINE_BYTES });
      this.cursors.set(file, cursor);
    } else if (st.size === cursor.offset) {
      return;
    }
    const plan = cursor.plan(st.size);
    if (plan.reset) this.o.events.reset(file);
    if (plan.start >= st.size) return;
    let fh: fsp.FileHandle | undefined;
    try {
      fh = await this.fsx.open(file, 'r');
      const buf = Buffer.alloc(READ_CHUNK);
      let pos = plan.start;
      while (pos < st.size && !this.stopped) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(READ_CHUNK, st.size - pos), pos);
        if (bytesRead === 0) break;
        pos += bytesRead;
        for (const line of cursor.feed(buf.subarray(0, bytesRead))) this.o.events.line(file, line);
      }
    } catch {
      // unreadable now (rotated, locked, gone): retry at the next poll from the same offset
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }
}
