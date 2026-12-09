// Pure parsing of what VS Code and ssh already know about machines. No I/O, no vscode import.

const MAX_INCLUDE_DEPTH = 5;
// Same rule as SshSource (src/node/ssh.ts): one argv element, never an option.
const TARGET = /^[A-Za-z0-9._@:[\]-]+$/;

export function isValidTarget(s: string): boolean {
  return !s.startsWith('-') && TARGET.test(s);
}

function tokens(rest: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(rest); m !== null; m = re.exec(rest)) out.push(m[1] ?? m[2] ?? '');
  return out;
}

/**
 * Concrete `Host` aliases from ssh config text, in first-seen order, without duplicates.
 * Aliases containing `*`, `?` or `!` and aliases that are not valid targets are skipped.
 * `readInclude` receives each raw `Include` pattern exactly as written (quotes removed, `~` and
 * relative paths NOT yet resolved, globs NOT yet expanded) and returns the text of every file it matches.
 * Includes are followed up to 5 levels deep.
 */
export function parseSshConfigHosts(text: string, readInclude: (pattern: string) => string[]): string[] {
  const out: string[] = [];
  const walk = (t: string, depth: number): void => {
    for (const raw of t.split(/\r?\n/)) {
      const m = /^\s*(host|include)(?:\s*=\s*|\s+)(.*)$/i.exec(raw);
      if (m === null) continue;
      const rest = (m[2] ?? '').replace(/(^|\s)#.*$/, '');
      if ((m[1] ?? '').toLowerCase() === 'include') {
        if (depth >= MAX_INCLUDE_DEPTH) continue;
        for (const pattern of tokens(rest)) for (const sub of readInclude(pattern)) walk(sub, depth + 1);
      } else {
        for (const alias of tokens(rest)) {
          if (/[*?!]/.test(alias) || !isValidTarget(alias) || out.includes(alias)) continue;
          out.push(alias);
        }
      }
    }
  };
  walk(text, 0);
  return out;
}

function hexJson(s: string): { hostName?: unknown; user?: unknown } | null {
  if (s.length === 0 || s.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(s)) return null;
  const bytes = new Uint8Array(s.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  try {
    const v: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return typeof v === 'object' && v !== null ? v : null;
  } catch {
    return null;
  }
}

/** `vscode-remote://ssh-remote+<host or hex JSON>/<path>` -> host (`user@host` when known) and path; else null. */
export function parseRemoteFolder(uri: string): { host: string; path: string } | null {
  const m = /^vscode-remote:\/\/ssh-remote(?:\+|%2B)([^/]+)(\/.*)?$/i.exec(uri);
  if (m === null) return null;
  let auth = m[1] ?? '';
  let path = m[2] ?? '/';
  try {
    auth = decodeURIComponent(auth);
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  const j = hexJson(auth);
  if (j !== null && typeof j.hostName === 'string') {
    auth = typeof j.user === 'string' && j.user !== '' ? `${j.user}@${j.hostName}` : j.hostName;
  }
  return isValidTarget(auth) ? { host: auth, path } : null;
}
