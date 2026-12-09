// Messages a webview may send to the extension. A webview shows untrusted log text, so everything it posts is
// checked here before use: a known type, the fields that type needs as non-empty bounded strings, nothing else kept.

export type SidebarMessage =
  | { type: 'ready' }
  | { type: 'open'; key: string }
  | { type: 'connect' | 'disconnect' | 'remove'; machineId: string }
  | { type: 'watch' | 'unwatch' | 'removeProject'; machineId: string; path: string };

const MAX_ID = 512;
const MAX_PATH = 4096;

const MACHINE_TYPES: readonly string[] = ['connect', 'disconnect', 'remove'];
const PROJECT_TYPES: readonly string[] = ['watch', 'unwatch', 'removeProject'];

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v !== '' && v.length <= max ? v : undefined;
}

export function validateSidebarMessage(m: unknown): SidebarMessage | null {
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  const type = o['type'];
  if (typeof type !== 'string') return null;
  if (type === 'ready') return { type };
  if (type === 'open') {
    const key = str(o['key'], MAX_ID);
    return key === undefined ? null : { type, key };
  }
  const machineId = str(o['machineId'], MAX_ID);
  if (machineId === undefined) return null;
  if (MACHINE_TYPES.includes(type)) return { type: type as 'connect' | 'disconnect' | 'remove', machineId };
  if (PROJECT_TYPES.includes(type)) {
    const path = str(o['path'], MAX_PATH);
    return path === undefined ? null : { type: type as 'watch' | 'unwatch' | 'removeProject', machineId, path };
  }
  return null;
}

/** The command each message runs, with the argument the command takes from a row's context menu too. */
export function sidebarCommand(m: Exclude<SidebarMessage, { type: 'ready' }>): [string, unknown] {
  switch (m.type) {
    case 'open':
      return ['agentLupe.openSession', m.key];
    case 'connect':
      return ['agentLupe.connect', { machineId: m.machineId }];
    case 'disconnect':
      return ['agentLupe.disconnect', { machineId: m.machineId }];
    case 'remove':
      return ['agentLupe.remove', { machineId: m.machineId }];
    case 'watch':
      return ['agentLupe.watch', { machineId: m.machineId, path: m.path }];
    case 'unwatch':
      return ['agentLupe.unwatch', { machineId: m.machineId, path: m.path }];
    case 'removeProject':
      return ['agentLupe.remove', { machineId: m.machineId, path: m.path }];
  }
}

/** The detail page only asks for its view: it shows a session and changes nothing. */
export type DetailMessage = { type: 'ready' };

export function validateDetailMessage(m: unknown): DetailMessage | null {
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return null;
  return (m as Record<string, unknown>)['type'] === 'ready' ? { type: 'ready' } : null;
}
