import type { SessionModel } from './session.ts';
import type { SessionEvent } from './types.ts';
import type { StatusRecord } from './status.ts';

export type SessionState =
  | 'waiting for you'
  | 'running'
  | 'no result'
  | 'busy'
  | 'idle'
  | 'format not recognised'
  | (string & {}); // an unknown status-file value is shown as it is

export interface StateView {
  state: SessionState;
  action: string;
  actionLong: string;
  /** The pending tool call the action shows, when it shows one (not for a subagent's `agent:` line). */
  call?: { tool: string; text: string };
}

export interface StateOptions {
  busyMs: number;
  noResultMs: number;
}

const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim();
const isSubagentCall = (e: SessionEvent): boolean => e.tool === 'Task' || e.tool === 'Agent';

export function formatAge(ms: number): string {
  if (!(ms > 0)) return '0s';
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.floor(ms / 3_600_000)}h`;
}

export function claudeProjectSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function deriveState(
  s: SessionModel,
  status: StatusRecord | undefined,
  now: number,
  o: StateOptions,
): StateView {
  const live = status !== undefined && status.alive ? status : undefined;
  const pending = s.pendingTool();
  const call = (e: SessionEvent): string => `${e.tool ?? ''}  ${oneLine(e.text)}`;
  const parts = (e: SessionEvent): { tool: string; text: string } => ({ tool: e.tool ?? '', text: oneLine(e.text) });

  if (live?.status === 'waiting') {
    const e = pending ?? s.pendingSubagentTool();
    return e === undefined
      ? { state: 'waiting for you', action: 'waiting for you', actionLong: 'Waiting for you' }
      : {
          state: 'waiting for you',
          action: call(e),
          call: parts(e),
          actionLong: `Waiting for you: ${e.tool ?? ''} ${e.text}`,
        };
  }

  if (s.recentBadRatio() > 0.5) {
    const text = `format not recognised (Claude Code ${s.version ?? 'unknown'})`;
    return { state: 'format not recognised', action: text, actionLong: text };
  }

  if (pending !== undefined) {
    const sub = isSubagentCall(pending) ? s.latestSubagentEvent() : undefined;
    if (sub !== undefined && sub.at > pending.at) {
      const subPending = s.pendingSubagentTool();
      const action = `agent: ${oneLine(sub.text) || 'working…'}`;
      if (subPending !== undefined && now - subPending.at >= o.noResultMs) {
        return { state: 'no result', action, actionLong: noResult(now - subPending.at, live !== undefined) };
      }
      return { state: 'running', action, actionLong: action };
    }
    const age = now - pending.at;
    if (age >= o.noResultMs) {
      return {
        state: 'no result',
        action: call(pending),
        actionLong: noResult(age, live !== undefined),
        call: parts(pending),
      };
    }
    const action = call(pending);
    return { state: 'running', action, actionLong: action, call: parts(pending) };
  }

  if (live !== undefined && live.status !== '' && live.status !== 'busy' && live.status !== 'idle') {
    return { state: live.status, action: live.status, actionLong: live.status };
  }
  if (live?.status === 'busy' || (s.lastEventAt > 0 && now - s.lastEventAt < o.busyMs)) {
    return { state: 'busy', action: 'thinking…', actionLong: 'thinking…' };
  }
  return { state: 'idle', action: 'idle', actionLong: 'idle' };
}

const noResult = (ageMs: number, hasStatus: boolean): string =>
  `No result for ${formatAge(ageMs)}: still running, or waiting${hasStatus ? '' : ' (no status file to tell)'}`;
