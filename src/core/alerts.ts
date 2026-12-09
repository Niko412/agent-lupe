// Decides when a session needs the person: pure, no vscode, no I/O. The hub feeds it the rows of connected
// machines and watched projects only, on each coalesced change.

export interface AlertRow {
  key: string;
  state: string;
  title: string;
  machine: string;
  /** The pending action, shown under the message (e.g. "Bash · npm publish"); empty when there is none. */
  action: string;
  /** How long a `no result` call has gone without one, for its message; default "30s". */
  age?: string;
}

export interface Alert {
  keys: string[];
  message: string;
  detail: string;
}

export type NotifyMode = 'waiting' | 'waitingAndNoResult' | 'off';

const WAITING = 'waiting for you';
const NO_RESULT = 'no result';

function single(r: AlertRow): Alert {
  const message =
    r.state === WAITING
      ? `Agent Lupe: ${r.title} on ${r.machine} is waiting for you`
      : `Agent Lupe: ${r.title} on ${r.machine} has had no result for ${r.age ?? '30s'}`;
  // A non-modal notification never shows `detail`, so the action goes in the message itself (R21).
  return { keys: [r.key], message: r.action === '' ? message : `${message} · ${r.action}`, detail: r.action };
}

function combined(rs: AlertRow[]): Alert {
  const n = rs.length;
  const waiting = rs.filter((r) => r.state === WAITING).length;
  const message =
    waiting === n
      ? `Agent Lupe: ${n} agents are waiting for you`
      : waiting === 0
        ? `Agent Lupe: ${n} agents have had no result for ${rs[0]?.age ?? '30s'}`
        : `Agent Lupe: ${n} agents are waiting for you or have had no result`;
  return { keys: rs.map((r) => r.key), message, detail: rs.map((r) => `${r.title} on ${r.machine}`).join(', ') };
}

/**
 * Remembers each session's last state and announces entries into `waiting for you` (and, in
 * `waitingAndNoResult`, into `no result`): once per entry, all entries of one call in one alert. A key missing from
 * a call is forgotten, so a session that comes back (watched or connected again) and is waiting is announced again.
 * States are remembered while notifications are off, so turning them on announces nothing already waiting.
 */
export class AlertTracker {
  private last = new Map<string, string>();

  update(rows: AlertRow[], mode: NotifyMode): Alert[] {
    const next = new Map<string, string>();
    const entered: AlertRow[] = [];
    for (const r of rows) {
      next.set(r.key, r.state);
      if (this.last.get(r.key) === r.state) continue;
      if (r.state === WAITING || (r.state === NO_RESULT && mode === 'waitingAndNoResult')) entered.push(r);
    }
    this.last = next;
    if (mode === 'off' || entered.length === 0) return [];
    return [entered.length === 1 ? single(entered[0]!) : combined(entered)];
  }
}
