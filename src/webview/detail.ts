// The session detail page: a heading with the folder, branch and state, a line with the machine, session and time
// since the last event, the current action, then the events newest first, as the approved mock shows them. The
// view arrives whole from the extension on each change; everything from it goes in as text. A long reply shows its
// start and a long output its last lines, each with a link-styled button to show the rest; which events are open
// and where the list was scrolled survive redraws and the tab being hidden (vscode.setState).

import type { DetailEvent, DetailView } from '../core/viewModel.ts';
import type { DetailMessage } from '../core/webviewMessages.ts';
import { el } from './dom.ts';
import { stateClass } from './stateClass.ts';
import { redrawer } from './viewKey.ts';

const REPLY_MAX = 260;
const OUTPUT_LINES = 4;

/** A reply over `max` characters: its start, cut at the last whitespace before `max`, then ` …`. */
export function collapseReply(text: string, max = REPLY_MAX): { shown: string; cut: boolean } {
  if (text.length <= max) return { shown: text, cut: false };
  let head = text.slice(0, max);
  // Never leave half of a surrogate pair (an emoji) at the end.
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  // A limit inside a word drops that word; a reply with no whitespace at all keeps the whole slice.
  const atWord = /\s/.test(text.charAt(head.length)) ? head : head.replace(/\s+\S*$/, '');
  const shown = atWord.replace(/\s+$/, '');
  return { shown: `${shown === '' ? head : shown} …`, cut: true };
}

/** Output over `lines` lines: its last `lines` lines and how many there are (a final newline ends a line). */
export function collapseOutput(text: string, lines = OUTPUT_LINES): { shown: string; total: number; cut: boolean } {
  const body = text.replace(/\n$/, '');
  const all = body.split('\n');
  if (all.length <= lines) return { shown: body, total: all.length, cut: false };
  return { shown: all.slice(-lines).join('\n'), total: all.length, cut: true };
}

interface VsCodeApi {
  postMessage(m: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

interface UiState {
  /** Events whose whole reply or output is shown. */
  open: string[];
  /** How far the event list was scrolled. */
  scroll: number;
}

const FOOTER =
  'Read-only. Parses ~/.claude/projects/*.jsonl on this PC, and on each SSH host in your settings every 3 s. No AI calls, nothing written.';

/** The chip and text style of an event: a tool call always carries a result mark, a reply or prompt never does. */
function kindClass(e: DetailEvent): string {
  if (e.noteKind !== '') return 'k-tool';
  return e.label === 'you' ? 'k-you' : 'k-said';
}

function noteClass(e: DetailEvent): string {
  switch (e.noteKind) {
    case 'ok':
      return 'n-ok';
    case 'failed':
      return 'n-failed';
    case 'running':
      return 'n-running';
    case 'no result':
      return 'n-noresult';
    default:
      return '';
  }
}

function boot(vscode: VsCodeApi): void {
  const saved = vscode.getState() as Partial<UiState> | undefined;
  const open = new Set(Array.isArray(saved?.open) ? saved.open.filter((x): x is string => typeof x === 'string') : []);
  let scroll = typeof saved?.scroll === 'number' && Number.isFinite(saved.scroll) ? saved.scroll : 0;
  let view: DetailView | undefined;
  const draw = redrawer();

  const save = (): void => vscode.setState({ open: [...open], scroll } satisfies UiState);
  const post = (m: DetailMessage): void => vscode.postMessage(m);

  function toggle(e: DetailEvent, label: string): HTMLElement {
    const b = el(
      'button',
      { class: 'more', type: 'button', 'data-fid': `t:${e.id}`, 'aria-expanded': String(open.has(e.id)) },
      label,
    );
    b.addEventListener('click', () => {
      if (open.has(e.id)) open.delete(e.id);
      else open.add(e.id);
      save();
      render();
    });
    return el('div', {}, b);
  }

  function eventRow(e: DetailEvent): HTMLElement {
    const k = kindClass(e);
    const isOpen = open.has(e.id);
    const chips = el('span', { class: 'chips' }, el('span', { class: `chip ${k}` }, e.label));
    if (e.agent !== undefined) {
      chips.append(el('span', { class: 'chip k-agent', title: e.agent }, 'agent'));
    }
    const body = el('div', { class: 'body' });
    let more: HTMLElement | undefined;
    if (k === 'k-said') {
      const r = collapseReply(e.text);
      body.append(el('div', { class: `text ${k}` }, isOpen ? e.text : r.shown));
      if (r.cut) more = toggle(e, isOpen ? 'Show less' : 'Show the whole reply');
    } else {
      body.append(el('div', { class: `text ${k}` }, e.text));
    }
    if (e.output !== undefined && e.output !== '') {
      const o = collapseOutput(e.output);
      body.append(el('pre', { class: 'out' }, el('code', {}, isOpen ? e.output.replace(/\n$/, '') : o.shown)));
      if (o.cut) more = toggle(e, isOpen ? 'Show less' : `Show all ${o.total} lines of output`);
    }
    if (more !== undefined) body.append(more);
    return el(
      'div',
      { class: 'event' },
      el('span', { class: 'time' }, e.time),
      chips,
      body,
      el('span', { class: `note ${noteClass(e)}` }, e.note),
    );
  }

  function render(): void {
    if (view === undefined) return;
    const v = view;
    const focused = document.activeElement?.getAttribute('data-fid') ?? null;
    // Forget open events the view no longer has (a session keeps its newest 200).
    const ids = new Set(v.events.map((e) => e.id));
    for (const id of [...open]) if (!ids.has(id)) open.delete(id);

    const meta = [v.host, `session ${v.sid}`];
    if (v.age !== '') meta.push(`last event ${v.age} ago`);
    meta.push('newest first');
    const events = el('div', { class: 'events' }, ...v.events.map(eventRow));
    document.body.replaceChildren(
      el(
        'div',
        { class: `head ${stateClass(v.state)}` },
        el(
          'div',
          { class: 'line1' },
          el('span', { class: 'folder' }, v.folder),
          el('span', { class: 'branch' }, v.branch),
          el('span', { class: 'badge' }, v.state),
        ),
        el('div', { class: 'meta' }, meta.join(' · ')),
        el('div', { class: 'action' }, v.actionLong),
      ),
      events,
      el('div', { class: 'footer' }, FOOTER),
    );
    events.scrollTop = scroll;
    events.addEventListener('scroll', () => {
      scroll = events.scrollTop;
      save();
    });
    if (focused !== null) {
      for (const b of document.querySelectorAll<HTMLElement>('[data-fid]')) {
        if (b.getAttribute('data-fid') === focused) {
          b.focus({ preventScroll: true });
          break;
        }
      }
    }
    save();
  }

  window.addEventListener('message', (e: MessageEvent<unknown>) => {
    const m = e.data as { type?: unknown; view?: unknown } | null;
    if (m === null || typeof m !== 'object' || m.type !== 'view' || typeof m.view !== 'object' || m.view === null) return;
    const next = m.view as DetailView;
    if (!Array.isArray(next.events)) return;
    draw(next, () => {
      view = next;
      render();
    });
  });

  post({ type: 'ready' });
}

// The page runs this; the unit tests import the helpers above in Node, where there is no webview API.
if (typeof acquireVsCodeApi === 'function') boot(acquireVsCodeApi());
