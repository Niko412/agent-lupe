import type { SessionModel } from './session.ts';
import type { SessionEvent } from './types.ts';
import type { StatusRecord } from './status.ts';
import { deriveState, formatAge } from './state.ts';
import type { SessionState, StateOptions } from './state.ts';

export interface SessionRow {
  key: string;
  machineId: string;
  folder: string;
  branch: string;
  title: string;
  state: SessionState;
  age: string;
  action: string;
  /** The pending tool call behind `action`, if any, as separate parts (for the notification). */
  call?: { tool: string; text: string };
  said: string;
}

export interface DetailEvent {
  id: string;
  kind: SessionEvent['kind'];
  time: string;
  label: string;
  text: string;
  output?: string;
  outputLines: number;
  note: string;
  noteKind: NoteKind;
  agent?: string;
}

export interface DetailView extends SessionRow {
  actionLong: string;
  sid: string;
  host: string;
  events: DetailEvent[]; // newest first
}

export interface ViewInput {
  machineId: string;
  host: string;
  sessionId: string;
  model: SessionModel;
  status?: StatusRecord;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The viewer's local 24-hour HH:MM:SS. */
function clock(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function folderOf(cwd: string | undefined): string {
  const parts = (cwd ?? '').split(/[\\/]/).filter((p) => p !== '');
  return parts[parts.length - 1] ?? '';
}

function build(i: ViewInput, now: number, o: StateOptions): { row: SessionRow; actionLong: string } {
  const v = deriveState(i.model, i.status, now, o);
  const folder = folderOf(i.model.cwd ?? i.status?.cwd);
  let said = '';
  const evs = i.model.events();
  for (let n = evs.length - 1; n >= 0; n--) {
    if (evs[n]!.kind === 'said') {
      said = evs[n]!.text;
      break;
    }
  }
  const row: SessionRow = {
    key: `${i.machineId}|${i.sessionId}`,
    machineId: i.machineId,
    folder,
    branch: i.model.branch ?? '',
    title: i.status?.name ?? i.model.title ?? folder,
    state: v.state,
    age: i.model.lastEventAt > 0 ? formatAge(now - i.model.lastEventAt) : '',
    action: v.action,
    said,
  };
  if (v.call !== undefined) row.call = v.call;
  return { row, actionLong: v.actionLong };
}

export function buildRow(i: ViewInput, now: number, o: StateOptions): SessionRow {
  return build(i, now, o).row;
}

export type NoteKind = 'ok' | 'failed' | 'running' | 'no result' | 'needs approval' | '';

/**
 * A tool call's result mark, as the mock draws it: a finished call shows `ok` or `failed`; only the newest pending
 * call is marked, by the session's state (`needs approval` while it waits for you, `no result yet` while it has no
 * result, else `running`); older pending calls, replies and prompts show nothing.
 */
export function resultMark(e: SessionEvent, newestPending: boolean, state: SessionState): { note: string; noteKind: NoteKind } {
  if (e.kind !== 'tool') return { note: '', noteKind: '' };
  if (e.result !== undefined) return e.result.ok ? { note: 'ok', noteKind: 'ok' } : { note: 'failed', noteKind: 'failed' };
  if (!newestPending) return { note: '', noteKind: '' };
  if (state === 'waiting for you') return { note: 'needs approval', noteKind: 'needs approval' };
  if (state === 'no result') return { note: 'no result yet', noteKind: 'no result' };
  return { note: 'running', noteKind: 'running' };
}

function detailEvent(e: SessionEvent, newestPending: boolean, state: SessionState): DetailEvent {
  const d: DetailEvent = {
    id: e.id,
    kind: e.kind,
    time: clock(e.at),
    label: e.kind === 'tool' ? (e.tool ?? 'tool') : e.kind,
    text: e.text,
    outputLines: 0,
    ...resultMark(e, newestPending, state),
  };
  if (e.kind === 'tool' && e.result !== undefined) {
    d.output = e.result.output;
    d.outputLines = e.result.output === '' ? 0 : e.result.output.replace(/\n$/, '').split('\n').length;
  }
  if (e.agent !== undefined) d.agent = e.agent;
  return d;
}

export function buildDetail(i: ViewInput, now: number, o: StateOptions): DetailView {
  const { row, actionLong } = build(i, now, o);
  const newestFirst = i.model.events().reverse();
  const newestPending = newestFirst.find((e) => e.kind === 'tool' && e.result === undefined);
  return {
    ...row,
    actionLong,
    sid: i.sessionId,
    host: i.host,
    events: newestFirst.map((e) => detailEvent(e, e === newestPending, row.state)),
  };
}

export function summaryLine(rows: SessionRow[], windowMinutes: number): string {
  const c = counts(rows);
  const span = windowMinutes === 60 ? 'hour' : `${windowMinutes} minutes`;
  return `${rows.length} ${rows.length === 1 ? 'session' : 'sessions'} active in the last ${span} · ${c.busy} busy · ${c.waiting} waiting for you · ${c.noResult} with no result`;
}

export function statusBarText(rows: SessionRow[]): string {
  const c = counts(rows);
  return `Agent Lupe: ${c.busy} busy · ${c.waiting} waiting · ${c.noResult} with no result`;
}

function counts(rows: SessionRow[]): { busy: number; waiting: number; noResult: number } {
  const n = (f: (r: SessionRow) => boolean): number => rows.filter(f).length;
  return {
    busy: n((r) => r.state === 'running' || r.state === 'busy'),
    waiting: n((r) => r.state === 'waiting for you'),
    noResult: n((r) => r.state === 'no result'),
  };
}


/**
 * What a detail tab shows: the hub's current view of its session, else the last one it had. A tab whose session has
 * left the hub (its machine disconnected) keeps its content when it is hidden and its page is rebuilt.
 */
export function keepLastDetail(): (fresh: DetailView | undefined) => DetailView | undefined {
  let last: DetailView | undefined;
  return (fresh) => {
    if (fresh !== undefined) last = fresh;
    return last;
  };
}
