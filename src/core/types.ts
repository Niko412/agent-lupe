export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; text: string; isError: boolean }
  | { type: 'other' };

export interface LogRecord {
  type: string;
  at: number;
  uuid?: string;
  sessionId?: string;
  cwd?: string;
  gitBranch?: string;
  isSidechain: boolean;
  isMeta: boolean;
  isCompactSummary: boolean;
  version?: string;
  aiTitle?: string;
  role?: 'user' | 'assistant';
  blocks: Block[];
}

export interface ToolResult {
  ok: boolean;
  output: string;
  truncated: boolean;
}

export interface SessionEvent {
  id: string;
  at: number;
  kind: 'you' | 'said' | 'tool';
  text: string;
  tool?: string;
  toolUseId?: string;
  result?: ToolResult;
  agent?: string;
}

export interface Limits {
  maxEvents: number; // 200
  maxOutputBytes: number; // 65536
}
