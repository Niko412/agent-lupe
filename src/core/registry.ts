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
/**
 * Stable machine id: `ssh:` + lower-cased host part. The user is not in it, so the same host found in ssh config
 * (`box`), in a recent folder (`ci@box`) or added by hand gets one id whichever source finds it, and the id
 * saved in `agentLupe.connected` survives a change of source. Same host with two different users is one machine.
 */
const idOf = (target: string): string => `ssh:${hostOf(target).toLowerCase()}`;

type Rec = Record<string, string[]>;
const RANK = { added: 0, 'ssh-config': 1, recent: 2 } as const;

export class Registry {
  private d: Discovered = { sshConfig: [], recent: [], added: [] };
  private readonly listeners = new Set<() => void>();

  private readonly store: Memento;

  constructor(store: Memento) {
    this.store = store;
  }

  setDiscovered(m: Discovered): void {
    this.d = m;
    this.fire();
  }

  /** Local first, then by label. One machine per host; an added target wins, then one that has a user. */
  machines(): Machine[] {
    const connected = new Set(this.store.get<string[]>(K_CONNECTED, [LOCAL]));
    const byId = new Map<string, Machine>();
    const add = (target: string, kind: keyof typeof RANK, label?: string): void => {
      if (!isValidTarget(target)) return;
      const id = idOf(target);
      const cur = byId.get(id);
      if (cur === undefined) {
        byId.set(id, { id, label: label ?? hostOf(target), target, kind: kind, connected: connected.has(id) });
        return;
      }
      const curKind = cur.kind as keyof typeof RANK;
      const better = RANK[kind] < RANK[curKind];
      if (kind === 'added' && curKind !== 'added') {
        cur.target = target;
        if (label !== undefined) cur.label = label;
      } else if (curKind !== 'added' && hasUser(target) && !hasUser(cur.target ?? '')) {
        cur.target = target;
      }
      if (better) cur.kind = kind;
    };
    for (const a of this.d.added) add(a.target, 'added', a.label);
    for (const h of this.d.sshConfig) add(h, 'ssh-config');
    for (const r of this.d.recent) add(r.host, 'recent');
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
    const out: string[] = [];
    for (const r of this.d.recent) {
      if (isValidTarget(r.host) && idOf(r.host) === machineId && !out.includes(r.path)) out.push(r.path);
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
  private fire(): void {
    for (const l of [...this.listeners]) l();
  }
}
