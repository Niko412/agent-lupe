import type { Block, LogRecord } from './types.ts';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const c of content) {
    if (isObj(c) && c.type === 'text' && typeof c.text === 'string') parts.push(c.text);
  }
  return parts.join('\n');
}

function parseBlock(b: unknown): Block {
  if (!isObj(b)) return { type: 'other' };
  if (b.type === 'text' && typeof b.text === 'string') return { type: 'text', text: b.text };
  if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
    return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
  }
  if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
    return { type: 'tool_result', toolUseId: b.tool_use_id, text: resultText(b.content), isError: b.is_error === true };
  }
  return { type: 'other' };
}

/** One JSONL line to a record; null for invalid JSON or a line without a `type`. Never throws. */
export function parseLogLine(line: string): LogRecord | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(o) || typeof o.type !== 'string') return null;

  const msg = isObj(o.message) ? o.message : undefined;
  let role: 'user' | 'assistant' | undefined;
  const roleRaw = msg?.role ?? o.type;
  if (roleRaw === 'user' || roleRaw === 'assistant') role = roleRaw;
  if (o.type !== 'user' && o.type !== 'assistant') role = undefined;

  let blocks: Block[] = [];
  if (role !== undefined && msg !== undefined) {
    const content = msg.content;
    if (typeof content === 'string') blocks = [{ type: 'text', text: content }];
    else if (Array.isArray(content)) blocks = content.map(parseBlock);
  }

  const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
  const rec: LogRecord = {
    type: o.type,
    at: Number.isNaN(ts) ? 0 : ts,
    isSidechain: o.isSidechain === true,
    isMeta: o.isMeta === true,
    isCompactSummary: o.isCompactSummary === true,
    blocks,
  };
  const uuid = str(o.uuid);
  if (uuid !== undefined) rec.uuid = uuid;
  const sessionId = str(o.sessionId);
  if (sessionId !== undefined) rec.sessionId = sessionId;
  const cwd = str(o.cwd);
  if (cwd !== undefined) rec.cwd = cwd;
  const gitBranch = str(o.gitBranch);
  if (gitBranch !== undefined) rec.gitBranch = gitBranch;
  const version = str(o.version);
  if (version !== undefined) rec.version = version;
  const aiTitle = str(o.aiTitle);
  if (aiTitle !== undefined) rec.aiTitle = aiTitle;
  if (role !== undefined) rec.role = role;
  return rec;
}
