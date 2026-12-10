import * as child_process from 'node:child_process';
import { FileCursor } from '../core/cursor.ts';
import { FrameParser } from '../core/frames.ts';
import type { Frame } from '../core/frames.ts';
import { parseStatusFile } from '../core/status.ts';
import type { SourceEvents } from './local.ts';

type RemoteOs = 'posix' | 'windows';

export interface SshSourceOptions {
  target: string;
  sshPath: string;
  configFile?: string;
  collector: (os: RemoteOs) => string;
  osHint?: RemoteOs;
  events: SourceEvents;
  onOsDetected?: (os: RemoteOs) => void;
  spawn?: typeof child_process.spawn;
  /** Waits before each reconnect; the last value repeats. Default 5 s, 15 s, 30 s. */
  backoffMs?: number[];
}

const TARGET = /^[A-Za-z0-9._@:[\]-]+$/;
const TAIL_BYTES = 2_097_152;
const MAX_LINE_BYTES = 4_194_304;
const STDERR_KEEP = 4096;
/**
 * What a machine prints when `sh` itself is missing: a POSIX shell (`sh: not found`, `bash: sh: command not found`,
 * `zsh: command not found: sh`), cmd.exe or PowerShell (`'sh' is not recognized`), or sshd unable to run the command.
 * ssh's own "No such file" (a missing IdentityFile or config) and a ProxyCommand's errors do not match.
 */
const NO_SHELL =
  /'sh' is not recognized|(?:^|\s)sh: (?:command )?not found|command not found: sh\b|exec request failed on channel/m;

export function shellMissing(stderr: string): boolean {
  return NO_SHELL.test(stderr);
}

const COMMANDS: Record<RemoteOs, string> = {
  posix: 'sh -s',
  windows: 'powershell -NoProfile -Command -',
};

/** The ssh argument array, in the fixed order. Throws on a target that could be read as an option. */
export function sshArgs(target: string, configFile: string | undefined, command: string): string[] {
  if (target.startsWith('-') || !TARGET.test(target)) throw new Error('invalid ssh target');
  const args: string[] = [];
  if (configFile !== undefined && configFile !== '') args.push('-F', configFile);
  args.push('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '--', target, command);
  return args;
}

/** A short reason for the user, from what ssh printed before it stopped. */
export function classifySshError(stderr: string, target: string): string {
  if (stderr.includes('Permission denied')) return 'auth failed';
  if (stderr.includes('Host key verification failed')) return `host key not trusted: run "ssh ${target}" once in a terminal`;
  if (stderr.includes('timed out')) return 'timed out';
  if (stderr.includes('Could not resolve hostname')) return 'unknown host';
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const last = lines[lines.length - 1];
  return last === undefined ? 'connection closed' : last.slice(0, 120);
}

interface FileState {
  cursor: FileCursor;
  started: boolean;
}

/** One long-lived ssh process to one machine, running the collector and turning its frames into events. */
export class SshSource {
  private readonly o: SshSourceOptions;
  private readonly spawnFn: typeof child_process.spawn;
  private readonly backoff: number[];
  private stopped = true;
  private child: child_process.ChildProcess | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  /** The current connection is the PowerShell try after `sh` was missing; if it fails too, POSIX comes back. */
  private fellBack = false;
  /** A HELLO arrived on some connection: the machine's OS is known, and a missing shell is no reason to switch. */
  private sawHello = false;
  private os: RemoteOs;
  /** Files seen by an earlier connection: a new connection resends their tails, so the consumer must rebuild them. */
  private readonly seenFiles = new Set<string>();
  /** Pids whose status was emitted on any connection: one the new connection does not report has ended meanwhile. */
  private readonly knownPids = new Set<number>();

  constructor(o: SshSourceOptions) {
    this.o = o;
    this.spawnFn = o.spawn ?? child_process.spawn;
    this.backoff = o.backoffMs !== undefined && o.backoffMs.length > 0 ? o.backoffMs : [5000, 15000, 30000];
    this.os = o.osHint ?? 'posix';
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const c = this.child;
    this.child = undefined;
    if (c !== undefined) {
      c.kill();
      // An orphaned remote process (a wrapper's child) must see its pipes break to stop.
      c.stdin?.destroy();
      c.stdout?.destroy();
      c.stderr?.destroy();
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const ev = this.o.events;
    const os = this.os;
    let args: string[];
    try {
      args = sshArgs(this.o.target, this.o.configFile, COMMANDS[os]);
    } catch (e) {
      ev.state({ kind: 'unreachable', reason: (e as Error).message });
      return;
    }
    ev.state({ kind: 'connecting' });
    const parser = new FrameParser();
    const files = new Map<string, FileState>();
    const statuses = new Map<number, string>();
    let hello = false;
    let firstEnd = true;
    const reported = new Set<number>();
    let ended = false;
    let stderr = '';
    let lastErr = '';
    let child: child_process.ChildProcess;
    try {
      child = this.spawnFn(this.o.sshPath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      this.retryLater(classifySshError((e as Error).message, this.o.target));
      return;
    }
    this.child = child;

    const live = (): boolean => !this.stopped && this.child === child;

    const onFrame = (f: Frame): void => {
      this.attempt = 0;
      // Only what ssh prints after the last frame can explain why the connection ended.
      stderr = '';
      switch (f.type) {
        case 'HELLO':
          this.os = f.os;
          this.sawHello = true;
          this.fellBack = false;
          if (!hello) {
            hello = true;
            ev.state({ kind: 'connected' });
            this.o.onOsDetected?.(f.os);
          }
          break;
        case 'CLOCK':
          ev.clock(f.nowMs);
          break;
        case 'RESET': {
          const st = files.get(f.path);
          if (st !== undefined) st.started = false;
          ev.reset(f.path);
          break;
        }
        case 'DATA': {
          let st = files.get(f.path);
          if (st === undefined) {
            st = { cursor: new FileCursor({ tailBytes: TAIL_BYTES, maxLineBytes: MAX_LINE_BYTES }), started: false };
            files.set(f.path, st);
            if (this.seenFiles.has(f.path)) ev.reset(f.path);
            this.seenFiles.add(f.path);
          }
          if (st.started && f.offset !== st.cursor.offset) {
            ev.reset(f.path);
            st.started = false;
          }
          if (!st.started) {
            st.cursor.begin(f.offset);
            st.started = true;
          }
          for (const line of st.cursor.feed(f.payload)) ev.line(f.path, line);
          break;
        }
        case 'STATUS': {
          reported.add(f.pid);
          this.knownPids.add(f.pid);
          const key = `${f.alive ? 1 : 0}${f.json}`;
          if (statuses.get(f.pid) === key) break;
          const rec = parseStatusFile(`${f.pid}.json`, f.json, f.alive);
          if (rec === null) break;
          statuses.set(f.pid, key);
          ev.status(rec);
          break;
        }
        case 'GONE':
          statuses.delete(f.pid);
          this.knownPids.delete(f.pid);
          ev.statusGone(f.pid);
          break;
        case 'ERR':
          lastErr = f.message;
          break;
        case 'END':
          if (firstEnd) {
            firstEnd = false;
            for (const pid of [...this.knownPids]) {
              if (reported.has(pid)) continue;
              this.knownPids.delete(pid);
              ev.statusGone(pid);
            }
          }
          break;
        case 'FILE':
          break;
      }
    };

    child.stdout?.on('data', (d: Buffer) => {
      if (!live()) return;
      for (const f of parser.push(d)) {
        if (!live()) return;
        onFrame(f);
      }
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString('utf8')).slice(-STDERR_KEEP);
    });
    child.stdin?.on('error', () => undefined);
    child.stdout?.on('error', () => undefined);
    child.stderr?.on('error', () => undefined);

    const finish = (): void => {
      if (ended) return;
      ended = true;
      if (!live()) return;
      this.child = undefined;
      if (this.fellBack) {
        // PowerShell failed too, before any HELLO: the next retry is POSIX again, and may fall back again.
        this.fellBack = false;
        this.os = 'posix';
      } else if (!hello && os === 'posix' && this.o.osHint === undefined && !this.sawHello && shellMissing(stderr)) {
        this.fellBack = true;
        this.os = 'windows';
        this.connect();
        return;
      }
      this.retryLater(classifySshError(stderr !== '' ? stderr : lastErr, this.o.target));
    };
    child.on('error', (e: Error) => {
      if (stderr === '') stderr = e.message;
      finish();
    });
    child.on('close', finish);

    // The script goes in on stdin, which stays open for the life of the connection: PowerShell's `-Command -`
    // and `sh -s` keep reading it, and closing it would look like a dropped connection.
    child.stdin?.write(this.o.collector(os));
  }

  private retryLater(reason: string): void {
    const ms = this.backoff[Math.min(this.attempt, this.backoff.length - 1)] ?? 30000;
    this.attempt++;
    this.o.events.state({ kind: 'unreachable', reason, retryInSec: Math.round(ms / 1000) });
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.connect();
    }, ms);
    this.timer.unref?.();
  }
}
