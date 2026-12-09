export interface StatusRecord {
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  status: string;
  statusUpdatedAt?: number;
  alive: boolean;
}

const FILE_NAME = /^(\d+)\.json$/;

/** Parses one `sessions/<pid>.json`. Returns null for other file names, bad JSON or a missing session id. */
export function parseStatusFile(fileName: string, text: string, alive: boolean): StatusRecord | null {
  const m = FILE_NAME.exec(fileName);
  if (m === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.sessionId !== 'string' || o.sessionId === '') return null;
  const rec: StatusRecord = {
    pid: typeof o.pid === 'number' ? o.pid : Number(m[1]),
    sessionId: o.sessionId,
    cwd: typeof o.cwd === 'string' ? o.cwd : '',
    status: typeof o.status === 'string' ? o.status.trim().toLowerCase() : '',
    alive,
  };
  if (typeof o.name === 'string' && o.name !== '') rec.name = o.name;
  if (typeof o.statusUpdatedAt === 'number') rec.statusUpdatedAt = o.statusUpdatedAt;
  return rec;
}
