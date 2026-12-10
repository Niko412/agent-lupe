// SessionHub: one source per connected machine, its lines folded into SessionModels, and the views built from them.
// No vscode import: the extension injects the sources, the clock and the alert sink, so this is unit-tested in Node.

import { AlertTracker } from '../core/alerts.ts';
import type { Alert, AlertRow, NotifyMode } from '../core/alerts.ts';
import { parseLogLine } from '../core/logLine.ts';
import type { Machine, Project, Registry } from '../core/registry.ts';
import { SessionModel } from '../core/session.ts';
import { formatAge } from '../core/state.ts';
import type { StateOptions } from '../core/state.ts';
import type { StatusRecord } from '../core/status.ts';
import type { Limits } from '../core/types.ts';
import { buildDetail, buildRow, statusBarText, summaryLine } from '../core/viewModel.ts';
import type { DetailView, SessionRow, ViewInput } from '../core/viewModel.ts';
import type { SourceEvents } from '../node/local.ts';

export interface Settings {
  windowMinutes: number;
  busySeconds: number;
  noResultSeconds: number;
  showLocal: boolean;
  notify: NotifyMode;
}

export interface SourceHandle {
  start(): void;
  stop(): void;
}

export interface Disposable {
  dispose(): void;
}

export interface MachineView {
  machine: Machine;
  note: string;
  noteKind: 'ok' | 'error';
  projects: { project: Project; sessions: SessionRow[] }[];
}

export interface SidebarView {
  summary: string;
  statusBar: string;
  /** How many watched sessions on connected machines are waiting for you (the status bar's warning colour). */
  waiting: number;
  machines: MachineView[];
}

export interface HubOptions {
  registry: Registry;
  settings: () => Settings;
  /** Builds a machine's source; it reports to `events` and is started and stopped by the hub. */
  sourceFactory: (m: Machine, events: SourceEvents) => SourceHandle;
  now: () => number;
  onAlert?: (a: Alert) => void;
  /** Change events are coalesced to at most one per this many ms (default 250). */
  coalesceMs?: number;
  /** Starts no source, and so reads nothing, until start() (`agentLupe.startWith` = `sidebarOpen`). */
  paused?: boolean;
}

/**
 * `agentLupe.startWith`: whether sources, the status bar and notifications start when the extension activates
 * (`vscodeStart`, the default, and any unknown value) or only when the sidebar first opens (`sidebarOpen`).
 */
export function startsAtActivation(startWith: unknown): boolean {
  return startWith !== 'sidebarOpen';
}

const LIMITS: Limits = { maxEvents: 200, maxOutputBytes: 65_536 };
const WAITING = 'waiting for you';
/** After a restart, a status file the new source has not reported again within this long is taken as gone. */
const UNCONFIRMED_MS = 60_000;

interface Session {
  model: SessionModel;
}

interface MachineState {
  machine: Machine;
  source: SourceHandle;
  /** What the source was started with; a change restarts it. */
  signature: string;
  conn: { kind: 'connected' | 'connecting' | 'unreachable'; reason?: string; retryInSec?: number };
  /** Remote now minus local now, from the last clock event. */
  offset: number;
  sessions: Map<string, Session>;
  statuses: Map<number, StatusRecord>;
  /** Which session each log file feeds. */
  files: Map<string, string>;
  /** Bumped on each (re)start: events from an older source are ignored. */
  gen: number;
  /** Files read before a restart: the new source resends their tails, so their events are rebuilt on arrival. */
  resend: Set<string>;
  /** Statuses known before a restart that the new source has not reported yet. */
  unconfirmed: Set<number>;
  restartedAt: number;
}

/** `…/<sid>.jsonl` → the session; `…/<sid>/subagents/agent-<x>.jsonl` → its parent session and the agent's name. */
function fileOwner(file: string): { sessionId: string; agent?: string } | undefined {
  const parts = file.split(/[\\/]/);
  const name = parts[parts.length - 1] ?? '';
  if (!name.endsWith('.jsonl')) return undefined;
  const stem = name.slice(0, -'.jsonl'.length);
  if (parts[parts.length - 2] === 'subagents' && stem.startsWith('agent-')) {
    const parent = parts[parts.length - 3];
    return parent === undefined || parent === '' ? undefined : { sessionId: parent, agent: stem };
  }
  return stem === '' ? undefined : { sessionId: stem };
}

const KIND_NOTE: Record<Machine['kind'], string> = {
  local: 'disconnected',
  'ssh-config': 'disconnected · from your SSH config',
  recent: 'disconnected · from recent folders',
  added: 'disconnected · added by you',
};

export class SessionHub {
  private readonly o: HubOptions;
  private readonly machines = new Map<string, MachineState>();
  private readonly listeners = new Set<() => void>();
  private readonly alerts = new AlertTracker();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly unsubscribe: () => void;
  private disposed = false;
  private paused: boolean;

  constructor(o: HubOptions) {
    this.o = o;
    this.paused = o.paused === true;
    this.unsubscribe = o.registry.onDidChange(() => this.sync());
    this.sync();
  }

  /** Starts, stops or restarts sources to match the registry and the settings. */
  sync(): void {
    if (this.disposed || this.paused) return;
    const wanted = new Map<string, Machine>();
    const showLocal = this.o.settings().showLocal;
    for (const m of this.o.registry.machines()) {
      if (m.connected && (m.kind !== 'local' || showLocal)) wanted.set(m.id, m);
    }
    for (const [id, st] of [...this.machines]) {
      const m = wanted.get(id);
      if (m === undefined || m.target !== st.machine.target) this.stopMachine(id);
      else if (this.signatureOf(m) !== st.signature) this.restartMachine(st, m);
      else st.machine = m;
    }
    for (const [id, m] of wanted) {
      if (!this.machines.has(id)) this.startMachine(m);
    }
    this.changed();
  }

  /** Ends a pause: starts the sources the registry and settings want. Does nothing if not paused. */
  start(): void {
    if (!this.paused) return;
    this.paused = false;
    this.sync();
  }

  /** Restarts every source: each reads its logs again from their tails, rebuilding what it had read. */
  refresh(): void {
    for (const st of [...this.machines.values()]) this.restartMachine(st, st.machine);
    this.sync();
  }

  sidebar(): SidebarView {
    const machines: MachineView[] = [];
    const showLocal = this.o.settings().showLocal;
    const all: SessionRow[] = [];
    for (const m of this.o.registry.machines()) {
      if (m.kind === 'local' && !showLocal) continue;
      const st = this.machines.get(m.id);
      if (st === undefined) {
        machines.push({ machine: m, note: KIND_NOTE[m.kind], noteKind: 'ok', projects: [] });
        continue;
      }
      const byCwd = new Map<string, SessionRow[]>();
      for (const i of this.inputs(st)) {
        const cwd = i.model.cwd ?? i.status?.cwd ?? '';
        if (cwd === '') continue;
        const list = byCwd.get(cwd) ?? [];
        list.push(this.row(i, st));
        byCwd.set(cwd, list);
      }
      const projects = this.o.registry.projects(m.id, [...byCwd.keys()]).map((project) => {
        const sessions = project.watched ? (byCwd.get(project.path) ?? []) : [];
        sessions.sort((a, b) => a.key.localeCompare(b.key));
        return { project, sessions };
      });
      for (const p of projects) all.push(...p.sessions);
      machines.push({ machine: m, ...this.note(m, st), projects });
    }
    const windowMinutes = this.o.settings().windowMinutes;
    return {
      summary: summaryLine(all, windowMinutes),
      statusBar: statusBarText(all),
      waiting: all.filter((r) => r.state === WAITING).length,
      machines,
    };
  }

  detail(key: string): DetailView | undefined {
    const bar = key.indexOf('|');
    if (bar < 0) return undefined;
    const st = this.machines.get(key.slice(0, bar));
    if (st === undefined) return undefined;
    const sessionId = key.slice(bar + 1);
    this.prune(st);
    const s = st.sessions.get(sessionId);
    if (s === undefined) return undefined;
    return buildDetail(this.input(st, sessionId, s), this.machineNow(st), this.stateOptions());
  }

  onDidChange(fn: () => void): Disposable {
    this.listeners.add(fn);
    return { dispose: () => void this.listeners.delete(fn) };
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    for (const id of [...this.machines.keys()]) this.stopMachine(id);
    this.listeners.clear();
  }

  // ---- sources ----

  private signatureOf(m: Machine): string {
    const s = this.o.settings();
    return JSON.stringify([m.target ?? '', [...this.o.registry.excludedSlugs(m.id)].sort(), s.windowMinutes]);
  }

  private startMachine(m: Machine): void {
    const st: MachineState = {
      machine: m,
      source: { start: () => undefined, stop: () => undefined },
      signature: this.signatureOf(m),
      conn: { kind: 'connecting' },
      offset: 0,
      sessions: new Map(),
      statuses: new Map(),
      files: new Map(),
      gen: 0,
      resend: new Set(),
      unconfirmed: new Set(),
      restartedAt: 0,
    };
    this.machines.set(m.id, st);
    this.launch(st);
  }

  /**
   * A new source for a machine that stays connected (watch / unwatch, a setting, Refresh). What was read is kept,
   * so rows and the alert memory survive: each resent file's events are rebuilt when its tail arrives, and a status
   * the new source never reports again is dropped after a minute.
   */
  private restartMachine(st: MachineState, m: Machine): void {
    st.source.stop();
    st.machine = m;
    st.signature = this.signatureOf(m);
    st.conn = { kind: 'connecting' };
    st.resend = new Set(st.files.keys());
    st.unconfirmed = new Set(st.statuses.keys());
    st.restartedAt = this.o.now();
    this.launch(st);
    this.changed();
  }

  private launch(st: MachineState): void {
    const gen = ++st.gen;
    const live = (): boolean => !this.disposed && this.machines.get(st.machine.id) === st && st.gen === gen;
    const events: SourceEvents = {
      line: (file, line) => {
        if (live()) this.onLine(st, file, line);
      },
      reset: (file) => {
        if (live()) this.onReset(st, file);
      },
      status: (rec) => {
        if (!live()) return;
        st.unconfirmed.delete(rec.pid);
        st.statuses.set(rec.pid, rec);
        if (rec.alive && !st.sessions.has(rec.sessionId)) st.sessions.set(rec.sessionId, this.newSession(rec.sessionId));
        this.changed();
      },
      statusGone: (pid) => {
        if (!live()) return;
        st.unconfirmed.delete(pid);
        if (st.statuses.delete(pid)) this.changed();
      },
      clock: (nowMs) => {
        if (!live()) return;
        st.offset = nowMs - this.o.now();
        this.changed();
      },
      state: (s) => {
        if (!live()) return;
        st.conn = { ...s };
        this.changed();
      },
    };
    st.source = this.o.sourceFactory(st.machine, events);
    st.source.start();
  }

  /** Stops a machine's source and forgets everything it read. */
  private stopMachine(id: string): void {
    const st = this.machines.get(id);
    if (st === undefined) return;
    this.machines.delete(id);
    st.source.stop();
    this.changed();
  }

  private newSession(sessionId: string): Session {
    return { model: new SessionModel(sessionId, LIMITS) };
  }

  private onLine(st: MachineState, file: string, line: string): void {
    const owner = fileOwner(file);
    if (owner === undefined) return;
    if (st.resend.delete(file)) this.dropFileEvents(st, owner);
    st.files.set(file, owner.sessionId);
    let s = st.sessions.get(owner.sessionId);
    if (s === undefined) {
      s = this.newSession(owner.sessionId);
      st.sessions.set(owner.sessionId, s);
    }
    const rec = parseLogLine(line);
    if (rec === null) s.model.noteBadLine();
    else s.model.apply(rec, owner.agent);
    this.changed();
  }

  /** The file is about to be resent from its tail: drop what it gave, so the lines that follow rebuild it. */
  private onReset(st: MachineState, file: string): void {
    const owner = fileOwner(file);
    if (owner === undefined) return;
    st.resend.delete(file);
    this.dropFileEvents(st, owner);
    this.changed();
  }

  private dropFileEvents(st: MachineState, owner: { sessionId: string; agent?: string }): void {
    st.sessions.get(owner.sessionId)?.model.dropEvents((e) => e.agent === owner.agent);
  }

  // ---- views ----

  private machineNow(st: MachineState): number {
    return this.o.now() + st.offset;
  }

  private stateOptions(): StateOptions {
    const s = this.o.settings();
    return { busyMs: s.busySeconds * 1000, noResultMs: s.noResultSeconds * 1000 };
  }

  private liveStatus(st: MachineState, sessionId: string): StatusRecord | undefined {
    let found: StatusRecord | undefined;
    for (const r of st.statuses.values()) {
      if (r.sessionId !== sessionId) continue;
      if (r.alive) return r;
      found ??= r;
    }
    return found;
  }

  /** Drops sessions with no event in the window and no live status file. */
  private prune(st: MachineState): void {
    if (st.unconfirmed.size > 0 && this.o.now() - st.restartedAt >= UNCONFIRMED_MS) {
      for (const pid of st.unconfirmed) st.statuses.delete(pid);
      st.unconfirmed.clear();
    }
    const cutoff = this.machineNow(st) - this.o.settings().windowMinutes * 60_000;
    let dropped = false;
    for (const [sid, s] of st.sessions) {
      if (s.model.lastEventAt >= cutoff) continue;
      if (this.liveStatus(st, sid)?.alive === true) continue;
      st.sessions.delete(sid);
      dropped = true;
    }
    if (!dropped) return;
    for (const [file, sid] of st.files) {
      if (st.sessions.has(sid)) continue;
      st.files.delete(file);
      st.resend.delete(file);
    }
  }

  private input(st: MachineState, sessionId: string, s: Session): ViewInput {
    const i: ViewInput = { machineId: st.machine.id, host: st.machine.label, sessionId, model: s.model };
    const status = this.liveStatus(st, sessionId);
    if (status !== undefined) i.status = status;
    return i;
  }

  private inputs(st: MachineState): ViewInput[] {
    this.prune(st);
    return [...st.sessions].map(([sid, s]) => this.input(st, sid, s));
  }

  private row(i: ViewInput, st: MachineState): SessionRow {
    return buildRow(i, this.machineNow(st), this.stateOptions());
  }

  private note(m: Machine, st: MachineState): { note: string; noteKind: 'ok' | 'error' } {
    const where = m.kind === 'local' ? 'local' : `ssh ${m.target ?? m.label}`;
    switch (st.conn.kind) {
      case 'connected':
        return { note: where, noteKind: 'ok' };
      case 'connecting':
        return { note: `${where} · connecting…`, noteKind: 'ok' };
      case 'unreachable': {
        const reason = st.conn.reason ?? 'connection closed';
        const retry = st.conn.retryInSec === undefined ? '' : `, retrying in ${st.conn.retryInSec} s`;
        return { note: `unreachable · ${reason}${retry}`, noteKind: 'error' };
      }
    }
  }

  // ---- change events and alerts ----

  private changed(): void {
    if (this.disposed || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, this.o.coalesceMs ?? 250);
  }

  private flush(): void {
    if (this.disposed) return;
    const view = this.sidebar();
    const s = this.o.settings();
    const rows: AlertRow[] = [];
    for (const m of view.machines) {
      for (const p of m.projects) {
        for (const r of p.sessions) {
          const action =
            r.call !== undefined
              ? [r.call.tool, r.call.text].filter((x) => x !== '').join(' · ')
              : r.action === r.state
                ? ''
                : r.action;
          rows.push({
            key: r.key,
            state: r.state,
            title: r.title,
            machine: m.machine.label,
            action,
            age: formatAge(s.noResultSeconds * 1000),
          });
        }
      }
    }
    for (const a of this.alerts.update(rows, s.notify)) this.o.onAlert?.(a);
    for (const fn of [...this.listeners]) fn();
  }
}
