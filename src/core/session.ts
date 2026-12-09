import type { Limits, LogRecord, SessionEvent } from './types.ts';

const CUT_MARK = '… output cut at 64 KB';
const RECENT = 20;

const asObj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The one-line text shown for a tool call. */
export function toolText(name: string, input: unknown): string {
  const i = asObj(input);
  switch (name) {
    case 'Bash':
      return s(i.command);
    case 'Read':
    case 'Edit':
    case 'Write':
      return s(i.file_path);
    case 'Grep':
      return `"${s(i.pattern)}" in ${s(i.path)}`;
    case 'Task':
    case 'Agent':
      return s(i.description);
    default:
      return (JSON.stringify(input) ?? '').slice(0, 200);
  }
}

function cut(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return { text, truncated: false };
  const head = buf.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, '');
  return { text: head + CUT_MARK, truncated: true };
}

export class SessionModel {
  lastEventAt = 0;
  cwd?: string;
  branch?: string;
  title?: string;
  version?: string;
  badLines = 0;
  goodLines = 0;

  private list: SessionEvent[] = [];
  private byToolUse = new Map<string, SessionEvent>();
  private recent: boolean[] = []; // true = bad
  private seq = 0;

  private readonly sessionId: string;
  private readonly limits: Limits;

  constructor(sessionId: string, limits: Limits) {
    this.sessionId = sessionId;
    this.limits = limits;
  }

  noteBadLine(): void {
    this.badLines++;
    this.remember(true);
  }

  recentBadRatio(): number {
    if (this.recent.length === 0) return 0;
    return this.recent.filter(Boolean).length / this.recent.length;
  }

  events(): SessionEvent[] {
    return this.list.slice();
  }

  pendingTool(): SessionEvent | undefined {
    return this.newest((e) => e.kind === 'tool' && e.result === undefined && e.agent === undefined);
  }

  pendingSubagentTool(): SessionEvent | undefined {
    return this.newest((e) => e.kind === 'tool' && e.result === undefined && e.agent !== undefined);
  }

  latestSubagentEvent(): SessionEvent | undefined {
    return this.newest((e) => e.agent !== undefined);
  }

  apply(rec: LogRecord, agent?: string): void {
    this.goodLines++;
    this.remember(false);
    if (rec.type === 'ai-title') {
      if (rec.aiTitle !== undefined) this.title = rec.aiTitle;
      return;
    }
    if (rec.role === undefined) return;

    if (!rec.isSidechain && agent === undefined) {
      if (rec.cwd !== undefined) this.cwd = rec.cwd;
      if (rec.gitBranch !== undefined) this.branch = rec.gitBranch;
    }
    if (rec.version !== undefined) this.version = rec.version;
    if (rec.at > this.lastEventAt) this.lastEventAt = rec.at;

    const base = rec.uuid ?? String(this.seq);
    this.seq++;
    const idFor = (n: number): string => `${this.sessionId}:${n === 0 ? base : `${base}.${n}`}`;
    if (rec.role === 'user' && !rec.isMeta && !rec.isCompactSummary) {
      const texts = rec.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
      const hasResult = rec.blocks.some((b) => b.type === 'tool_result');
      if (texts.length > 0 && !hasResult && !texts[0]!.startsWith('<')) {
        this.push({ id: idFor(0), at: rec.at, kind: 'you', text: this.cutText(texts.join('\n')) }, agent);
      }
    }

    rec.blocks.forEach((b, n) => {
      if (b.type === 'text') {
        if (rec.role === 'assistant' && b.text.trim() !== '') {
          this.push({ id: idFor(n), at: rec.at, kind: 'said', text: this.cutText(b.text) }, agent);
        }
      } else if (b.type === 'tool_use') {
        const ev: SessionEvent = {
          id: idFor(n),
          at: rec.at,
          kind: 'tool',
          text: toolText(b.name, b.input),
          tool: b.name,
          toolUseId: b.id,
        };
        this.push(ev, agent);
        this.byToolUse.set(b.id, ev);
      } else if (b.type === 'tool_result') {
        const ev = this.byToolUse.get(b.toolUseId);
        if (ev === undefined) return;
        const c = cut(b.text, this.limits.maxOutputBytes);
        ev.result = { ok: !b.isError, output: c.text, truncated: c.truncated };
      }
    });
  }

  /** Drops the events one log file gave, before that file's tail is read again (a reset), so none is counted twice. */
  dropEvents(pred: (e: SessionEvent) => boolean): void {
    this.list = this.list.filter((e) => {
      if (!pred(e)) return true;
      if (e.toolUseId !== undefined) this.byToolUse.delete(e.toolUseId);
      return false;
    });
  }

  private cutText(t: string): string {
    return cut(t, this.limits.maxOutputBytes).text;
  }

  private push(ev: SessionEvent, agent?: string): void {
    if (agent !== undefined) ev.agent = agent;
    // Kept in time order: a subagent's log and a re-read (reset) log arrive after lines that are newer.
    let i = this.list.length;
    while (i > 0 && this.list[i - 1]!.at > ev.at) i--;
    this.list.splice(i, 0, ev);
    while (this.list.length > this.limits.maxEvents) {
      const old = this.list.shift()!;
      if (old.toolUseId !== undefined) this.byToolUse.delete(old.toolUseId);
    }
  }

  private newest(pred: (e: SessionEvent) => boolean): SessionEvent | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i]!;
      if (pred(e)) return e;
    }
    return undefined;
  }

  private remember(bad: boolean): void {
    this.recent.push(bad);
    if (this.recent.length > RECENT) this.recent.shift();
  }
}
