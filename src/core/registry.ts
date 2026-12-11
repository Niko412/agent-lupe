import { isValidTarget } from './hosts.ts';
import { claudeProjectSlug } from './state.ts';

export interface Memento {
  get<T>(key: string, fallback: T): T;
  update(key: string, v: unknown): PromiseLike<void>;
}
export interface Machine {
  id: string;
  label: string;
  target?: string;
  kind: 'local' | 'ssh-config' | 'recent' | 'added';
  connected: boolean;
}
export interface Project {
  machineId: string;
  path: string;
  watched: boolean;
  added: boolean;
}
export interface Discovered {
  sshConfig: string[];
  recent: { host: string; path: string }[];
  added: { target: string; label?: string }[];
}

const K_CONNECTED = 'agentLupe.connected';
const K_UNWATCHED = 'agentLupe.unwatched';
const K_PROJECTS = 'agentLupe.projects';
const LOCAL = 'local';

/** The host part of a target: what follows the last `@`. User, if any, never takes part in identity. */
const hostOf = (target: string): string => target.slice(target.lastIndexOf('@') + 1);
const hasUser = (target: string): boolean => target.includes('@');
const userOf = (target: string): string => (hasUser(target) ? target.slice(0, target.lastIndexOf('@')) : '');
/**
 * Stable machine id. A user-less host is `ssh:<host>`, lower-cased. A target that names a user is
 * `ssh:<user>@<host>`: each account has its own ~/.claude, so `ci@h` and `root@h` are two machines. A user-less
 * entry merges into the one user entry of its host (see machines()) and then takes that entry's id.
 * The same discovery input always gives the same ids.
 */
const idOf = (target: string): string =>
  `ssh:${hasUser(target) ? `${userOf(target)}@` : ''}${hostOf(target).toLowerCase()}`;

type Rec = Record<string, string[]>;
const RANK = { added: 0, 'ssh-config': 1, recent: 2 } as const;

export class Registry {
  private d: Discovered = { sshConfig: [], recent: [], added: [] };
  private readonly listeners = new Set<() => void>();

  private readonly store: Memento;
  /** What the shared keys held when this Registry last announced a change: see checkStore(). */
  private seen: string;

  constructor(store: Memento) {
    this.store = store;
    this.seen = this.snapshot();
  }

  /**
   * The store is VS Code's globalState, which every window shares: Connect, Disconnect, Watch and Add project in
   * one window change it for all. Announces such a change made elsewhere, so this window's sources follow it.
   * Called on a timer; a change this Registry made itself was announced already and is not announced again.
   */
  checkStore(): void {
    if (this.snapshot() !== this.seen) this.fire();
  }

  setDiscovered(m: Discovered): void {
    this.d = m;
    this.fire();
  }

  /**
   * Local first, then by label. Entries merge by host when at most one side names a user: `box` + `ci@box` is one
   * machine with target `ci@box`; `ci@box` and `root@box` stay two. Within one machine an added target wins, then
   * the one with a user; kind ranks added > ssh-config > recent.
   */
  machines(): Machine[] {
    const connected = new Set(this.store.get<string[]>(K_CONNECTED, [LOCAL]));
    const byId = new Map<string, Machine>();
    const merge = (cur: Machine, target: string, kind: keyof typeof RANK, label?: string): void => {
      const curKind = cur.kind as keyof typeof RANK;
      if (kind === 'added' && curKind !== 'added') {
        cur.target = target;
        if (label !== undefined) cur.label = label;
      } else if (curKind !== 'added' && hasUser(target) && !hasUser(cur.target ?? '')) {
        cur.target = target;
      }
      if (RANK[kind] < RANK[curKind]) cur.kind = kind;
    };
    const add = (target: string, kind: keyof typeof RANK, label?: string): void => {
      if (!isValidTarget(target)) return;
      const id = idOf(target);
      const cur = byId.get(id);
      if (cur === undefined) {
        byId.set(id, { id, label: label ?? hostOf(target), target, kind, connected: false });
      } else {
        merge(cur, target, kind, label);
      }
    };
    for (const a of this.d.added) add(a.target, 'added', a.label);
    for (const h of this.d.sshConfig) add(h, 'ssh-config');
    for (const r of this.d.recent) add(r.host, 'recent');

    const byHost = new Map<string, Machine[]>();
    for (const m of byId.values()) {
      const h = hostOf(m.target ?? '').toLowerCase();
      byHost.set(h, [...(byHost.get(h) ?? []), m]);
    }
    for (const [host, ms] of byHost) {
      const withUser = ms.filter((m) => hasUser(m.target ?? ''));
      const bare = ms.find((m) => !hasUser(m.target ?? ''));
      if (withUser.length === 1 && bare !== undefined) {
        const only = withUser[0];
        if (only !== undefined) {
          const keep = only.target;
          merge(only, bare.target ?? host, bare.kind as keyof typeof RANK, bare.kind === 'added' ? bare.label : undefined);
          only.target = keep;
          byId.delete(bare.id);
        }
      } else if (withUser.length > 1) {
        for (const m of withUser) if (m.kind !== 'added') m.label = m.target ?? m.label;
      }
    }
    for (const m of byId.values()) m.connected = connected.has(m.id);
    const remote = [...byId.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
    return [{ id: LOCAL, label: 'this PC', kind: 'local', connected: connected.has(LOCAL) }, ...remote];
  }

  /** Rows: sessions in the window, added by hand, or unwatched. Recent folders are not rows. */
  projects(machineId: string, seenCwds: string[]): Project[] {
    const added = this.rec(K_PROJECTS)[machineId] ?? [];
    const unwatched = this.rec(K_UNWATCHED)[machineId] ?? [];
    const paths = [...new Set([...seenCwds, ...added, ...unwatched])].sort();
    return paths.map((path) => ({
      machineId,
      path,
      watched: !unwatched.includes(path),
      added: added.includes(path),
    }));
  }

  connect(id: string): void {
    this.setList(K_CONNECTED, (l) => (l.includes(id) ? l : [...l, id]), [LOCAL]);
  }
  disconnect(id: string): void {
    this.setList(K_CONNECTED, (l) => l.filter((x) => x !== id), [LOCAL]);
  }
  watch(machineId: string, path: string): void {
    this.setRec(K_UNWATCHED, machineId, (l) => l.filter((p) => p !== path));
  }
  unwatch(machineId: string, path: string): void {
    this.setRec(K_UNWATCHED, machineId, (l) => (l.includes(path) ? l : [...l, path]));
  }
  addProject(machineId: string, path: string): void {
    this.setRec(K_PROJECTS, machineId, (l) => (l.includes(path) ? l : [...l, path]));
  }
  /** Drops a hand-added project. An unwatched mark stays, so the row stays until it is watched again. */
  removeProject(machineId: string, path: string): void {
    this.setRec(K_PROJECTS, machineId, (l) => l.filter((p) => p !== path));
  }

  excludedSlugs(machineId: string): Set<string> {
    return new Set((this.rec(K_UNWATCHED)[machineId] ?? []).map(claudeProjectSlug));
  }

  /** Folders VS Code recently opened on this machine, for the Add project… picker only. */
  recentFolders(machineId: string): string[] {
    const ms = this.machines();
    const out: string[] = [];
    for (const r of this.d.recent) {
      if (!isValidTarget(r.host) || out.includes(r.path)) continue;
      let id = idOf(r.host);
      if (!ms.some((m) => m.id === id)) {
        // a user-less entry merged into the host's single user machine
        const host = hostOf(r.host).toLowerCase();
        const same = ms.filter((m) => m.target !== undefined && hostOf(m.target).toLowerCase() === host);
        if (same.length === 1 && same[0] !== undefined) id = same[0].id;
      }
      if (id === machineId) out.push(r.path);
    }
    return out;
  }

  onDidChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private rec(key: string): Rec {
    return this.store.get<Rec>(key, {});
  }
  private setRec(key: string, machineId: string, f: (l: string[]) => string[]): void {
    const all = this.rec(key);
    void this.store.update(key, { ...all, [machineId]: f(all[machineId] ?? []) });
    this.fire();
  }
  private setList(key: string, f: (l: string[]) => string[], fallback: string[]): void {
    void this.store.update(key, f(this.store.get<string[]>(key, fallback)));
    this.fire();
  }
  private snapshot(): string {
    return JSON.stringify([this.store.get<unknown>(K_CONNECTED, null), this.rec(K_UNWATCHED), this.rec(K_PROJECTS)]);
  }
  private fire(): void {
    this.seen = this.snapshot();
    for (const l of [...this.listeners]) l();
  }
}
