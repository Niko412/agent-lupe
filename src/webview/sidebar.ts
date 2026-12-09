// The sidebar webview: the summary line, then each machine with its projects and their sessions, as the approved
// mock shows them. The view arrives whole from the extension on each change; everything from it goes in as text.

import type { MachineView, SidebarView } from '../extension/hub.ts';
import type { SessionRow } from '../core/viewModel.ts';
import type { SidebarMessage } from '../core/webviewMessages.ts';
import { el, svg } from './dom.ts';
import { sameView, viewKey } from './viewKey.ts';

interface VsCodeApi {
  postMessage(m: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

interface UiState {
  /** Connected machines the user folded. */
  collapsed: string[];
  /** The session row last opened, highlighted as the mock's selected row. */
  selected?: string;
}

const vscode = acquireVsCodeApi();

function loadState(): UiState {
  const s = vscode.getState() as Partial<UiState> | undefined;
  const collapsed = Array.isArray(s?.collapsed) ? s.collapsed.filter((x): x is string => typeof x === 'string') : [];
  return typeof s?.selected === 'string' ? { collapsed, selected: s.selected } : { collapsed };
}

let ui = loadState();
let view: SidebarView | undefined;
/** The last view drawn, as viewKey gives it: an equal re-post is not drawn again. */
let drawn: string | undefined;

const post = (m: SidebarMessage): void => vscode.postMessage(m);
const save = (): void => vscode.setState(ui);
/** Context keys for VS Code's row menus (`contributes.menus["webview/context"]`); always built with JSON.stringify. */
const context = (o: Record<string, string | boolean>): string =>
  JSON.stringify({ ...o, preventDefaultContextMenuItems: true });

/** A CSS class for each state; an unknown status-file value is shown as it is, in the neutral colour. */
function stateClass(state: string): string {
  switch (state) {
    case 'waiting for you':
      return 'st-waiting';
    case 'running':
      return 'st-running';
    case 'busy':
      return 'st-busy';
    case 'no result':
      return 'st-noresult';
    case 'idle':
      return 'st-idle';
    case 'format not recognised':
      return 'st-format';
    default:
      return 'st-other';
  }
}

const chevron = (): SVGElement =>
  svg(
    'svg',
    { class: 'chev', 'aria-hidden': 'true', width: '12', height: '12', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2' },
    svg('path', { d: 'M6 9l6 6 6-6' }),
  );

const folderIcon = (): SVGElement =>
  svg(
    'svg',
    { class: 'folder', 'aria-hidden': 'true', width: '14', height: '14', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8' },
    svg('path', { d: 'M3 6h6l2 2h10v10H3z' }),
  );

function pill(label: string, fid: string, onClick: () => void): HTMLElement {
  const b = el('button', { class: 'pill', type: 'button', 'data-fid': fid }, label);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

function sessionRow(s: SessionRow): HTMLElement {
  const st = stateClass(s.state);
  const said = s.said.split('\n')[0] ?? '';
  const row = el(
    'button',
    {
      class: `row ${st}${ui.selected === s.key ? ' selected' : ''}`,
      type: 'button',
      'data-fid': `s:${s.key}`,
      'data-vscode-context': context({ webviewSection: 'session', key: s.key }),
    },
    el(
      'span',
      { class: 'line1' },
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      el('span', { class: 'title ell' }, s.title),
      el('span', { class: 'branch ell' }, s.branch),
      el('span', { class: 'state' }, s.state),
      el('span', { class: 'age' }, s.age),
    ),
    el('span', { class: 'action ell' }, s.action),
    el('span', { class: 'said ell' }, said),
  );
  row.addEventListener('click', () => {
    ui.selected = s.key;
    save();
    for (const r of document.querySelectorAll('.row.selected')) r.classList.remove('selected');
    row.classList.add('selected');
    post({ type: 'open', key: s.key });
  });
  return row;
}

function machineGroup(mv: MachineView): HTMLElement {
  const m = mv.machine;
  const expanded = m.connected && !ui.collapsed.includes(m.id);
  const name = m.label.toUpperCase();
  const toggle = el(
    'button',
    {
      class: 'toggle',
      type: 'button',
      'data-fid': `m:${m.id}:toggle`,
      'aria-expanded': String(expanded),
      'aria-label': `${expanded ? 'Collapse' : 'Expand'} ${name}`,
    },
    chevron(),
    el('span', { class: 'name' }, name),
  );
  if (!m.connected) toggle.setAttribute('disabled', '');
  toggle.addEventListener('click', () => {
    ui.collapsed = expanded ? [...ui.collapsed, m.id] : ui.collapsed.filter((x) => x !== m.id);
    save();
    render();
  });
  const head = el(
    'div',
    {
      class: `machine${expanded ? '' : ' collapsed'}`,
      'data-vscode-context': context({
        webviewSection: 'machine',
        machineId: m.id,
        connected: m.connected,
        removable: m.kind === 'added',
      }),
    },
    toggle,
    el('span', { class: `note ell${mv.noteKind === 'error' ? ' error' : ''}`, title: mv.note }, mv.note),
    pill(m.connected ? 'Disconnect' : 'Connect', `m:${m.id}:pill`, () =>
      post({ type: m.connected ? 'disconnect' : 'connect', machineId: m.id }),
    ),
  );
  const group = el('div', { class: 'group' }, head);
  if (!expanded) return group;
  for (const { project: p, sessions } of mv.projects) {
    group.append(
      el(
        'div',
        {
          class: `project${p.watched ? '' : ' unwatched'}`,
          'data-vscode-context': context({
            webviewSection: 'project',
            machineId: p.machineId,
            path: p.path,
            watched: p.watched,
            removable: p.added,
          }),
        },
        folderIcon(),
        el('span', { class: 'path ell', title: p.path }, p.path),
        el('span', { class: 'count' }, p.watched ? String(sessions.length) : ''),
        pill(p.watched ? 'Unwatch' : 'Watch', `p:${p.machineId}|${p.path}`, () =>
          post({ type: p.watched ? 'unwatch' : 'watch', machineId: p.machineId, path: p.path }),
        ),
      ),
    );
    for (const s of sessions) group.append(sessionRow(s));
  }
  return group;
}

function render(): void {
  if (view === undefined) return;
  const focused = document.activeElement?.getAttribute('data-fid') ?? null;
  const scroll = document.scrollingElement?.scrollTop ?? 0;
  document.body.replaceChildren(
    el('div', { class: 'summary' }, view.summary),
    el('div', { class: 'machines' }, ...view.machines.map(machineGroup)),
  );
  if (focused !== null) {
    for (const e of document.querySelectorAll<HTMLElement>('[data-fid]')) {
      if (e.getAttribute('data-fid') === focused) {
        e.focus({ preventScroll: true });
        break;
      }
    }
  }
  if (document.scrollingElement !== null) document.scrollingElement.scrollTop = scroll;
}

document.body.setAttribute('data-vscode-context', context({}));

window.addEventListener('message', (e: MessageEvent<unknown>) => {
  const m = e.data as { type?: unknown; view?: unknown } | null;
  if (m === null || typeof m !== 'object' || m.type !== 'view' || typeof m.view !== 'object' || m.view === null) return;
  if (sameView(drawn, m.view)) return;
  drawn = viewKey(m.view);
  view = m.view as SidebarView;
  render();
});

post({ type: 'ready' });
