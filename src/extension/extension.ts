import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isValidTarget, parseRemoteFolder, parseSshConfigHosts } from '../core/hosts.ts';
import { Registry } from '../core/registry.ts';
import type { Discovered, Machine } from '../core/registry.ts';
import type { NotifyMode } from '../core/alerts.ts';
import { userValue } from '../core/userSettings.ts';
import { LocalSource } from '../node/local.ts';
import type { SourceEvents } from '../node/local.ts';
import { SshSource } from '../node/ssh.ts';
import { buildCollector } from '../node/collector.ts';
import { DetailPanels } from './detail.ts';
import { SessionHub, startsAtActivation } from './hub.ts';
import { SIDEBAR_VIEW_ID, SidebarProvider } from './sidebar.ts';
import type { Settings, SourceHandle } from './hub.ts';

type RemoteOs = 'posix' | 'windows';

const TAIL_BYTES = 2_097_152;
const MAX_LINE_BYTES = 4_194_304;
const INTERVAL_SEC = 3;
const NOTIFY_MODES: readonly string[] = ['waiting', 'waitingAndNoResult', 'off'];

let hub: SessionHub | undefined;

const home = (): string => os.homedir();
const claudeDir = (): string => {
  const env = process.env['CLAUDE_CONFIG_DIR'];
  return env !== undefined && env !== '' ? env : path.join(home(), '.claude');
};

/**
 * A setting from the user's own settings (or its default), never from a workspace or folder: a repository's
 * `.vscode/settings.json` cannot set what Agent Lupe runs or reads (userSettings.ts).
 */
function userSetting(section: string, key: string): unknown {
  try {
    return userValue(vscode.workspace.getConfiguration(section).inspect<unknown>(key));
  } catch {
    return undefined;
  }
}

/** One of our own settings, `agentLupe.<key>`, from the user's settings. */
const lupe = (key: string): unknown => userSetting('agentLupe', key);

/** Remote-SSH's own settings, from the user's settings: they are not ours to declare. Absent → ''. */
function remoteSsh(name: 'configFile' | 'path'): string {
  const v = userSetting('remote.SSH', name);
  return typeof v === 'string' ? v.trim() : '';
}

function settings(): Settings & { sshPath: string } {
  const num = (v: unknown, fallback: number): number => (typeof v === 'number' && v >= 1 ? v : fallback);
  const notify = lupe('notify');
  const ownPath = lupe('sshPath');
  const own = typeof ownPath === 'string' ? ownPath.trim() : '';
  const remote = remoteSsh('path');
  return {
    windowMinutes: Math.floor(num(lupe('activeWindowMinutes'), 60)),
    busySeconds: num(lupe('busySeconds'), 30),
    noResultSeconds: num(lupe('noResultSeconds'), 30),
    showLocal: lupe('showLocal') !== false,
    notify: typeof notify === 'string' && NOTIFY_MODES.includes(notify) ? (notify as NotifyMode) : 'waiting',
    sshPath: own !== '' ? own : remote !== '' ? remote : 'ssh',
  };
}

// ---- discovery (read-only) ----

function expandHome(p: string): string {
  if (p === '~') return home();
  return p.startsWith('~/') || p.startsWith('~\\') ? path.join(home(), p.slice(2)) : p;
}

const globRe = (seg: string): RegExp =>
  new RegExp(`^${seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);

/** The files an absolute pattern names, with `*` and `?` expanded in any segment. */
function glob(pattern: string): string[] {
  const abs = path.resolve(pattern);
  const root = path.parse(abs).root;
  let cur = [root];
  for (const seg of abs.slice(root.length).split(/[\\/]/).filter((s) => s !== '')) {
    const next: string[] = [];
    for (const dir of cur) {
      if (!/[*?]/.test(seg)) {
        next.push(path.join(dir, seg));
        continue;
      }
      let names: string[];
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      const re = globRe(seg);
      for (const n of names.sort()) if (re.test(n)) next.push(path.join(dir, n));
    }
    cur = next;
  }
  return cur;
}

function sshConfigHosts(): string[] {
  const configured = remoteSsh('configFile');
  const file = configured !== '' ? expandHome(configured) : path.join(home(), '.ssh', 'config');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const sshDir = path.join(home(), '.ssh');
  const readInclude = (pattern: string): string[] => {
    const expanded = expandHome(pattern);
    const abs = path.isAbsolute(expanded) ? expanded : path.join(sshDir, expanded);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const f of glob(abs)) {
      const key = path.resolve(f);
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (fs.statSync(f).isFile()) out.push(fs.readFileSync(f, 'utf8'));
      } catch {
        // an unreadable include is skipped, as ssh does
      }
    }
    return out;
  };
  try {
    return parseSshConfigHosts(text, readInclude);
  } catch {
    return [];
  }
}

function uriText(u: unknown): string | undefined {
  if (u === null || typeof u !== 'object') return undefined;
  if (u instanceof vscode.Uri) return u.toString();
  const o = u as { scheme?: unknown; authority?: unknown; path?: unknown };
  if (typeof o.scheme !== 'string' || typeof o.authority !== 'string') return undefined;
  return `${o.scheme}://${o.authority}${typeof o.path === 'string' ? o.path : ''}`;
}

/** Remote-SSH folders VS Code opened recently; none if the internal command is missing or fails. */
async function recentRemoteFolders(): Promise<{ host: string; path: string }[]> {
  try {
    const r = await vscode.commands.executeCommand<{ workspaces?: unknown }>('_workbench.getRecentlyOpened');
    const out: { host: string; path: string }[] = [];
    for (const w of Array.isArray(r?.workspaces) ? r.workspaces : []) {
      const text = uriText((w as { folderUri?: unknown } | null)?.folderUri);
      const f = text === undefined ? null : parseRemoteFolder(text);
      if (f !== null) out.push(f);
    }
    return out;
  } catch {
    return [];
  }
}

interface HostEntry {
  target: string;
  label?: string;
}

const entryTarget = (x: unknown): string =>
  typeof x === 'string' ? x.trim() : typeof (x as HostEntry | null)?.target === 'string' ? (x as HostEntry).target.trim() : '';

/** `agentLupe.hosts`: `{ target, label? }` as declared; plain target strings are still read. */
function addedHosts(): HostEntry[] {
  const raw = lupe('hosts');
  const out: HostEntry[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    const target = entryTarget(x);
    if (!isValidTarget(target)) continue;
    const label = typeof x === 'object' && x !== null ? (x as HostEntry).label : undefined;
    out.push(typeof label === 'string' && label !== '' ? { target, label } : { target });
  }
  return out;
}

/** The machine id a target gets (registry.ts): the user kept, the host lower-cased. */
function idOfTarget(t: string): string {
  const at = t.lastIndexOf('@');
  return `ssh:${at < 0 ? '' : t.slice(0, at + 1)}${t.slice(at + 1).toLowerCase()}`;
}

async function discover(registry: Registry): Promise<void> {
  const d: Discovered = { sshConfig: sshConfigHosts(), recent: await recentRemoteFolders(), added: addedHosts() };
  registry.setDiscovered(d);
}

// ---- activation ----

/** `store` is the globalState every window shares: the integration tests write it as another window would. */
export function activate(context: vscode.ExtensionContext): { hub: SessionHub; store: vscode.Memento } {
  const registry = new Registry(context.globalState);
  const osKey = (id: string): string => `agentLupe.os.${id}`;

  const sourceFactory = (m: Machine, events: SourceEvents): SourceHandle => {
    const s = settings();
    if (m.kind === 'local') {
      return new LocalSource({
        configDir: claudeDir(),
        windowMinutes: s.windowMinutes,
        excludeSlugs: () => registry.excludedSlugs(m.id),
        events,
        pollMs: INTERVAL_SEC * 1000,
      });
    }
    const excluded = [...registry.excludedSlugs(m.id)];
    const configFile = remoteSsh('configFile');
    const hint = context.globalState.get<string>(osKey(m.id), '');
    return new SshSource({
      target: m.target ?? '',
      sshPath: s.sshPath,
      ...(configFile !== '' ? { configFile: expandHome(configFile) } : {}),
      ...(hint === 'posix' || hint === 'windows' ? { osHint: hint } : {}),
      collector: (o: RemoteOs) =>
        buildCollector(o, {
          windowMinutes: s.windowMinutes,
          tailBytes: TAIL_BYTES,
          maxLineBytes: MAX_LINE_BYTES,
          intervalSec: INTERVAL_SEC,
          excludeSlugs: excluded,
        }),
      events,
      onOsDetected: (o) => void context.globalState.update(osKey(m.id), o),
    });
  };

  const h = new SessionHub({
    registry,
    settings,
    sourceFactory,
    now: () => Date.now(),
    onAlert: (a) => {
      void vscode.window.showWarningMessage(a.message, { detail: a.detail }, 'Open', "Don't notify").then((pick) => {
        if (pick === 'Open') {
          const only = a.keys.length === 1 ? a.keys[0] : undefined;
          if (only !== undefined) void vscode.commands.executeCommand('agentLupe.openSession', only);
          else void vscode.commands.executeCommand('workbench.view.extension.agentLupe');
        } else if (pick === "Don't notify") {
          void vscode.workspace.getConfiguration('agentLupe').update('notify', 'off', vscode.ConfigurationTarget.Global);
        }
      });
    },
    // Nothing is read, connected or shown until startAll() (R38: `agentLupe.startWith`).
    paused: true,
  });
  hub = h;

  let started = false;
  /** Starts the sources, the status bar item and with them the notifications; once. */
  const startAll = (): void => {
    if (started) return;
    started = true;
    const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
    bar.command = 'workbench.view.extension.agentLupe';
    const paint = (): void => {
      const v = h.sidebar();
      bar.text = v.statusBar;
      bar.backgroundColor = v.waiting > 0 ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    };
    // Connect, Disconnect, Watch and Add project in another window change the shared state: follow them here.
    const follow = setInterval(() => registry.checkStore(), 3000);
    context.subscriptions.push(bar, h.onDidChange(paint), { dispose: () => clearInterval(follow) });
    h.start();
    paint();
    bar.show();
    void discover(registry).catch(() => undefined);
  };
  /** A command handler that starts everything first: every command but Settings acts on what is read. */
  const starting =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      startAll();
      return fn(...args);
    };

  const machineArg = (arg: unknown): string | undefined => {
    if (typeof arg === 'string') return arg;
    const id = (arg as { machineId?: unknown } | null | undefined)?.machineId;
    return typeof id === 'string' ? id : undefined;
  };
  const projectArg = (arg: unknown): { machineId: string; path: string } | undefined => {
    const o = arg as { machineId?: unknown; path?: unknown } | null | undefined;
    return typeof o?.machineId === 'string' && typeof o.path === 'string' ? { machineId: o.machineId, path: o.path } : undefined;
  };
  const pickMachine = async (filter: (m: Machine) => boolean, placeHolder: string): Promise<Machine | undefined> => {
    const items = registry
      .machines()
      .filter(filter)
      .map((m) => ({ label: m.label, description: m.target ?? '', m }));
    return (await vscode.window.showQuickPick(items, { placeHolder }))?.m;
  };
  const pickProject = async (watched: boolean): Promise<{ machineId: string; path: string } | undefined> => {
    const items = h.sidebar().machines.flatMap((m) =>
      m.projects
        .filter((p) => p.project.watched === watched)
        .map((p) => ({ label: p.project.path, description: m.machine.label, p: p.project })),
    );
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Project' });
    return pick === undefined ? undefined : { machineId: pick.p.machineId, path: pick.p.path };
  };
  const hostsList = (): unknown[] => {
    const cur = lupe('hosts');
    return Array.isArray(cur) ? cur : [];
  };

  const details = new DetailPanels(context.extensionUri, h);
  context.subscriptions.push(
    { dispose: () => h.dispose() },
    vscode.workspace.onDidChangeConfiguration((e) => {
      // Before startAll() nothing is read; the hub ignores sync and refresh while paused.
      if (!started) return;
      if (e.affectsConfiguration('agentLupe.hosts') || e.affectsConfiguration('remote.SSH.configFile')) {
        void discover(registry).catch(() => undefined);
      }
      // A new ssh program or config file takes a fresh connection; other settings restart only what they change.
      if (
        e.affectsConfiguration('agentLupe.sshPath') ||
        e.affectsConfiguration('remote.SSH.path') ||
        e.affectsConfiguration('remote.SSH.configFile')
      ) {
        h.refresh();
      } else if (e.affectsConfiguration('agentLupe')) h.sync();
    }),
    vscode.commands.registerCommand('agentLupe.refresh', starting(async () => {
      await discover(registry).catch(() => undefined);
      h.refresh();
    })),
    vscode.commands.registerCommand('agentLupe.addMachine', starting(async () => {
      const input = await vscode.window.showInputBox({
        prompt: 'SSH target, as you would pass it to ssh: an alias, a host or user@host',
        placeHolder: 'ci@ubuntu-ci-2',
        validateInput: (v) =>
          isValidTarget(v.trim()) ? null : 'Use letters, digits and . _ @ : [ ] - only, and do not start with -',
      });
      const target = input?.trim();
      if (target === undefined || !isValidTarget(target)) return;
      const list = hostsList();
      if (list.some((x) => entryTarget(x) === target)) return;
      await vscode.workspace
        .getConfiguration('agentLupe')
        .update('hosts', [...list, { target }], vscode.ConfigurationTarget.Global);
    })),
    vscode.commands.registerCommand('agentLupe.addProject', starting(async (arg?: unknown) => {
      const id = machineArg(arg);
      const m =
        id !== undefined
          ? registry.machines().find((x) => x.id === id)
          : await pickMachine((x) => x.connected, 'Add a project on');
      if (m === undefined) return;
      const enter = 'Enter a path…';
      const pick = await vscode.window.showQuickPick([...registry.recentFolders(m.id), enter], {
        placeHolder: 'Project folder',
      });
      if (pick === undefined) return;
      const folder = pick === enter ? (await vscode.window.showInputBox({ prompt: `Folder on ${m.label}` }))?.trim() : pick;
      if (folder !== undefined && folder !== '') registry.addProject(m.id, folder);
    })),
    vscode.commands.registerCommand('agentLupe.connect', starting(async (arg?: unknown) => {
      const id = machineArg(arg) ?? (await pickMachine((m) => !m.connected, 'Connect to'))?.id;
      if (id !== undefined) registry.connect(id);
    })),
    vscode.commands.registerCommand('agentLupe.disconnect', starting(async (arg?: unknown) => {
      const id = machineArg(arg) ?? (await pickMachine((m) => m.connected, 'Disconnect from'))?.id;
      if (id !== undefined) registry.disconnect(id);
    })),
    vscode.commands.registerCommand('agentLupe.watch', starting(async (arg?: unknown) => {
      const p = projectArg(arg) ?? (await pickProject(false));
      if (p !== undefined) registry.watch(p.machineId, p.path);
    })),
    vscode.commands.registerCommand('agentLupe.unwatch', starting(async (arg?: unknown) => {
      const p = projectArg(arg) ?? (await pickProject(true));
      if (p !== undefined) registry.unwatch(p.machineId, p.path);
    })),
    vscode.commands.registerCommand('agentLupe.remove', starting(async (arg?: unknown) => {
      const p = projectArg(arg);
      if (p !== undefined) {
        registry.removeProject(p.machineId, p.path);
        return;
      }
      const id = machineArg(arg) ?? (await pickMachine((m) => m.kind === 'added', 'Remove'))?.id;
      const m = registry.machines().find((x) => x.id === id);
      if (m === undefined || m.kind !== 'added') return;
      registry.disconnect(m.id);
      const keep = hostsList().filter((x) => {
        const t = entryTarget(x);
        return t !== m.target && idOfTarget(t) !== m.id;
      });
      await vscode.workspace.getConfiguration('agentLupe').update('hosts', keep, vscode.ConfigurationTarget.Global);
    })),
    vscode.window.registerWebviewViewProvider(SIDEBAR_VIEW_ID, new SidebarProvider(context.extensionUri, h, startAll)),
    details,
    // Opens a session's detail tab, or focuses it if open; false when the hub knows no such session.
    // The key comes as a string (the sidebar, a notification) or in a session row's menu context, as `{ key }`.
    vscode.commands.registerCommand('agentLupe.openSession', starting((arg?: unknown) => {
      const key = typeof arg === 'string' ? arg : (arg as { key?: unknown } | null | undefined)?.key;
      return typeof key === 'string' ? details.open(key) : false;
    })),
    vscode.commands.registerCommand('agentLupe.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', '@ext:NikolayChernuha.agent-lupe'),
    ),
  );

  if (startsAtActivation(lupe('startWith'))) startAll();
  return { hub: h, store: context.globalState };
}

export function deactivate(): void {
  hub?.dispose();
  hub = undefined;
}
