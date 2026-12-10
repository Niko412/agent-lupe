# Agent Lupe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only VS Code extension, published to the Visual Studio Marketplace and Open VSX, that shows every
Claude Code session on this machine and on the user's SSH machines, what each is doing now, and its full timeline.

**Architecture:** A pure core (`src/core`, no `vscode` and no I/O) parses Claude Code's JSONL logs and status
files into sessions, states and view models. Two sources feed it raw bytes: a local reader (`src/node/local.ts`)
and one long-lived `ssh` process per connected machine, which runs a collector script read from stdin
(`remote/collect.sh` or `remote/collect.ps1`) and streams framed lines back. The extension layer (`src/extension`)
holds the machine and project registry, the settings and the commands, and renders two webviews: the sidebar
(machine → project → session) and a detail tab per session.

**Tech Stack:** TypeScript 5 (type-checked with `tsc --noEmit`, run by Node 22 with `--experimental-strip-types`
in tests), esbuild bundling, `node:test`, `@vscode/test-electron`, `@vscode/vsce`, `ovsx`, GitHub Actions. No
runtime dependencies.

**Spec:** [`docs/superpowers/specs/2026-12-09-agent-watch-design.md`](../specs/2026-12-09-agent-watch-design.md).
Read it before any task. The release automation copies `Niko412/worktree-hopper` (`.github/workflows/build.yml`,
`scripts/release-guard.sh`, `scripts/release.sh`, `test/manifest.test.js`, `test/integration/run.js`): read those
files there before tasks 1, 12 and 14.

## Global Constraints

- Repo `Niko412/agent-lupe` (public, MIT, author "Nikolay Chernuha"), local folder `c:\git\agent-watch`, branch
  `main`.
- `package.json`: `name` `agent-lupe`, `displayName` `Agent Lupe`, `publisher` `NikolayChernuha`, `engines.vscode`
  `^1.85.0`, `extensionKind` `["ui"]`, `activationEvents` `["onView:agentLupe.sidebar", "onStartupFinished"]` (R38), `main` `./dist/extension.js`,
  `icon` `images/icon-256.png`, `categories` `["Other", "Visualization"]`, no `dependencies`.
- The name, icon and listing never use "Claude" or Anthropic's marks as the product's name; "for Claude Code" is
  allowed as a description. README and MARKETPLACE.md say "Not affiliated with Anthropic."
- Network: nothing but `ssh` processes to machines the user connected. No telemetry, no update checks, no AI calls,
  no remote resources in webviews.
- Never write, lock or rename anything under any machine's Claude config folder (`$CLAUDE_CONFIG_DIR`, else
  `~/.claude`). Open only `projects/**/*.jsonl` and `sessions/<digits>.json`; never `*.key`.
- Settings are `"scope": "application"`. The prefix is `agentLupe`: `agentLupe.hosts`, `agentLupe.sshPath`,
  `agentLupe.activeWindowMinutes` (60), `agentLupe.busySeconds` (30), `agentLupe.noResultSeconds` (30),
  `agentLupe.showLocal` (true), `agentLupe.notify` (`waiting` | `waitingAndNoResult` | `off`, default `waiting`), `agentLupe.startWith` (`vscodeStart` | `sidebarOpen`, default `vscodeStart`: with `sidebarOpen` nothing is read, connected or shown until the sidebar first opens or a command runs; a change applies at the next start; R38). SSH also reads `remote.SSH.configFile` and `remote.SSH.path`. Every setting, these two included, is read from the user's own settings only
  (`inspect(key).globalValue`, else the default), never a workspace's or folder's.
- Bounds: 200 events per session; 64 KB of output per event (`… output cut at 64 KB`); a first read takes a log's
  last 2 MB (2,097,152 bytes); a line over 4 MB (4,194,304 bytes) is skipped; poll every 3 s; reconnect after 5 s,
  15 s, 30 s, then every 30 s.
- SSH arguments, in order: `[-F <remote.SSH.configFile>]`, `-o BatchMode=yes`, `-o ConnectTimeout=10`,
  `-o ServerAliveInterval=15`, `--`, `<target>`, `<remote command>`. Started with `spawn` and an argument array,
  never a shell. A target must match `^[A-Za-z0-9._@:\[\]-]+$` and not start with `-`.
- Webviews: CSP `default-src 'none'; style-src ${cspSource}; script-src 'nonce-…'; img-src ${cspSource}`. Log text
  goes in with `textContent` only, never `innerHTML`. Messages from webviews are validated before use.
- Copy on screen is exactly the mock's and the spec's (see task 8 for the updated mock).
- Tests never reach the network: SSH is tested with a fake `ssh` (task 6).
- Commit messages: a plain sentence about the outcome, no `feat:` prefixes; end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A log line cut in half by a read** (Claude Code mid-write): the half is kept and joined to the next read,
   never dropped or reported as a bad line. Test in task 4 (`partial line waits for its newline`) and task 5
   (`DATA chunks split a line`).
2. **Multi-byte UTF-8 split across a read or a base64 chunk** (Cyrillic, emoji, CJK in prompts): decoded intact.
   Test in task 4 (`multibyte character split across chunks`) and task 5.
3. **A Remote-SSH folder URI with a hex-encoded authority** (`vscode-remote://ssh-remote+7b22686f73744e616d65223a…/`):
   the host is decoded from the JSON (`hostName`, with `user` if present), not shown as hex. Test in task 7.
4. **A machine with no Claude config folder, or with Claude Code never run**: shows connected with no sessions, not
   unreachable or an error. Test in task 5 (script against an empty home) and task 6.
5. **Windows paths and paths with spaces as `cwd`** (`C:\Users\A B\repo`): the project groups correctly, the slug
   matches Claude Code's folder name, and unwatching it excludes the right folder. Test in task 3 (`slug`) and
   task 7 (`unwatch excludes slug`).

---

## File structure

```
package.json, package-lock.json, tsconfig.json, esbuild.mjs, .gitignore, .vscodeignore, LICENSE
README.md                 GitHub readme (development, release)
MARKETPLACE.md            store listing (vsce --readme-path)
CHANGELOG.md
images/icon-256.png       store icon (from icon.png)
images/screenshot.png     listing screenshot, from fixture data
media/agent-lupe.svg      activity-bar and view icon (from code-side-icon.svg)
media/sidebar.css, media/detail.css
remote/collect.sh         POSIX collector, read by `sh -s`
remote/collect.ps1        Windows collector, read by `powershell -NoProfile -Command -`
src/core/types.ts         shared types
src/core/logLine.ts       one JSONL line → LogRecord
src/core/session.ts       SessionModel: events, pending tools, subagents, bounds
src/core/status.ts        sessions/<pid>.json → StatusRecord
src/core/state.ts         state, labels, ages, slug
src/core/viewModel.ts     sidebar and detail view data, summary strings
src/core/cursor.ts        FileCursor: tail start, incremental lines, shrink, partial and long lines
src/core/frames.ts        FrameParser for the collector's output
src/core/hosts.ts         ssh config hosts, recent remote folders, target validation
src/core/registry.ts      machines, projects, connect / watch state, persistence
src/node/local.ts         LocalSource: watch + poll the local config folder
src/node/ssh.ts           SshSource: one ssh process per machine, OS detection, backoff
src/node/collector.ts     builds the collector script text with its parameters
src/extension/extension.ts   activate: wiring, commands, status bar
src/extension/hub.ts         SessionHub: sources → SessionModels → view models, change events
src/extension/sidebar.ts     WebviewViewProvider `agentLupe.sidebar`
src/extension/detail.ts      WebviewPanel per session
src/webview/sidebar.ts, src/webview/detail.ts, src/webview/dom.ts   webview scripts (bundled to dist/webview)
test/unit/*.test.ts       node:test, core and node layers
test/fixtures/            synthetic logs and status files (never real session content)
test/fake-ssh.mjs         stands in for ssh: runs the remote command locally
test/integration/run.js, suite.js   VS Code integration tests
scripts/release-guard.sh, scripts/release.sh, scripts/make-icon.py
.github/workflows/build.yml
```

---

### Task 1: Repository, manifest and CI that runs the unit tests

**Files:**
- Create: `package.json`, `tsconfig.json`, `esbuild.mjs`, `.gitignore`, `.vscodeignore`, `LICENSE`, `CHANGELOG.md`,
  `scripts/make-icon.py`, `images/icon-256.png`, `media/agent-lupe.svg`, `.github/workflows/build.yml` (unit job
  only), `src/extension/extension.ts` (empty `activate` / `deactivate`)
- Move: `code-side-icon.svg` → `media/agent-lupe.svg` (the owner's drawing; replace `stroke="#C5C5C5"` with
  `stroke="currentColor"`); delete the earlier `media/agent-lupe.svg` draft first. Keep `icon.png` at the root as
  the source.
- Test: `test/unit/manifest.test.ts`

**Interfaces:**
- Produces: `npm run build` (esbuild: `src/extension/extension.ts` → `dist/extension.js` cjs, external `vscode`;
  `src/webview/{sidebar,detail}.ts` → `dist/webview/*.js` iife; copies `remote/*` to `dist/remote/`),
  `npm run typecheck` (`tsc --noEmit`), `npm test` (`node --experimental-strip-types --test test/unit/*.test.ts`).
- `tsconfig.json`: `strict`, `module` `nodenext`, `allowImportingTsExtensions`, `noEmit`, `verbatimModuleSyntax`
  (imports carry `.ts`; no enums or namespaces, so Node can strip types).

- [ ] **Step 1: Write `test/unit/manifest.test.ts`**, adapted from worktree-hopper's `test/manifest.test.js`:
  every setting read in `src/**` (`get('x')` on the `agentLupe` configuration) is declared; every declared setting
  appears in `MARKETPLACE.md` (skip until task 13 with `{ todo: true }`); every declared command is registered in
  `src/extension/**`; the Marketplace fields of Global Constraints are present and equal; `icon` exists and is a
  256×256 PNG (read the IHDR bytes); `LICENSE` exists; `package-lock.json` name and version match; the newest
  `CHANGELOG.md` entry is the version; `dependencies` is absent or empty; every setting has
  `"scope": "application"`; `media/agent-lupe.svg` contains `currentColor` and no other colour value.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL (no package.json fields yet).
- [ ] **Step 3: Create the files.** `package.json` per Global Constraints with version `0.1.0`, the view container
  (`viewsContainers.activitybar`: id `agentLupe`, title `Agent Lupe`, icon `media/agent-lupe.svg`) and view
  (`views.agentLupe`: type `webview`, id `agentLupe.sidebar`, name `Agent Lupe`), the six settings, and
  `galleryBanner` `{ "color": "#0b2a4a", "theme": "dark" }`. `scripts/make-icon.py` (Pillow, run by hand, not in
  CI): trim `icon.png` to its alpha bounding box, centre it on a transparent square with 6 % margin, resize to
  256×256 with LANCZOS, write `images/icon-256.png`; run it and commit the PNG. `CHANGELOG.md` starts with
  `## 0.1.0` (unreleased notes). `.vscodeignore` excludes `src/**`, `test/**`, `scripts/**`, `docs/**`,
  `.github/**`, `node_modules/**`, `*.vsix`, `icon.png`, `code-side-icon.*`, `README.md`, `tsconfig.json`,
  `esbuild.mjs`. `build.yml`: the `unit` job of worktree-hopper (Node 22, `npm ci`, `npm run typecheck`,
  `npm test`) on push to `main`, tags `v*` and pull requests, as a matrix over `ubuntu-latest`, `windows-latest`
  and `macos-latest` (the spec runs unit tests on all three; the PowerShell collector is tested on Windows), with
  `shellcheck scripts/*.sh remote/collect.sh` on Ubuntu only (guard each `shellcheck` with a check that the file
  exists until tasks 5 and 14 add them).
- [ ] **Step 4: Run** `npm run typecheck && npm test && npm run build`. Expected: PASS, `dist/extension.js` exists.
- [ ] **Step 5: Commit** (with the spec, the plan, `icon.png`) and push to `origin main`; check the CI run is green
  with `gh run watch`.

```bash
git add -A && git commit -m "The repository builds, tests its manifest and runs CI" && git push -u origin main
```

### Task 2: Log lines and the session model

**Files:**
- Create: `src/core/types.ts`, `src/core/logLine.ts`, `src/core/session.ts`, `test/fixtures/logs/*.jsonl`
- Test: `test/unit/logLine.test.ts`, `test/unit/session.test.ts`

**Interfaces:**
- Produces (in `types.ts`):
  ```ts
  export type Block =
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: unknown }
    | { type: 'tool_result'; toolUseId: string; text: string; isError: boolean }
    | { type: 'other' };
  export interface LogRecord { type: string; at: number; sessionId?: string; cwd?: string; gitBranch?: string;
    isSidechain: boolean; isMeta: boolean; version?: string; aiTitle?: string; role?: 'user' | 'assistant';
    blocks: Block[] }
  export interface ToolResult { ok: boolean; output: string; truncated: boolean }
  export interface SessionEvent { id: string; at: number; kind: 'you' | 'said' | 'tool'; text: string;
    tool?: string; toolUseId?: string; result?: ToolResult; agent?: string }
  export interface Limits { maxEvents: number; maxOutputBytes: number }   // 200, 65536
  ```
- Produces: `parseLogLine(line: string): LogRecord | null` (null for invalid JSON or no `type`);
  `class SessionModel { constructor(sessionId: string, limits: Limits); apply(rec: LogRecord, agent?: string): void;
  events(): SessionEvent[] /* oldest first */; pendingTool(): SessionEvent | undefined; lastEventAt: number;
  cwd?: string; branch?: string; title?: string; version?: string; badLines: number; goodLines: number }`.
- `toolText(name, input): string`: the one-line text for a tool call: `Bash` → `input.command`; `Read`/`Edit`/
  `Write` → `input.file_path`; `Grep` → `"<pattern>" in <path>`; `Task`/`Agent` → `input.description`; anything
  else → `JSON.stringify(input)` cut to 200 characters.

- [ ] **Step 1: Write fixtures** in the real shape (spec, *Sources*), invented content only: `basic.jsonl` (a typed
  prompt, an assistant text, a `Bash` tool_use and its tool_result in a later `user` line, an `ai-title` line, an
  `attachment` line, a `thinking` block with empty text), `meta.jsonl` (a `user` line with `isMeta: true`, one with
  `<system-reminder>` text, one with a compaction summary, a slash-command echo), `error.jsonl` (a tool_result with
  `is_error: true`), `subagent.jsonl` plus `subagents/agent-a1.jsonl`.
- [ ] **Step 2: Write tests.** `logLine.test.ts`: `parses user and assistant lines with their blocks`,
  `returns null for invalid JSON`, `keeps ai-title`, `ignores unknown block types as other`.
  `session.test.ts`: `a typed prompt is a you event` (and none of `meta.jsonl`'s lines are: expect 0 `you`
  events), `assistant text is a said event`, `thinking with no text adds nothing`, `a tool_result folds into its
  tool event` (`result.ok === true`, `output` is the result text, no separate event), `an error result is ok:false`,
  `a tool_use without result is pending`, `keeps only the newest 200 events`, `output over 64 KB is cut and marked`
  (`truncated: true`, output ends with `… output cut at 64 KB`), `a result for a tool_use older than the kept events
  is dropped`, `subagent events carry agent and the Task description`, `title comes from ai-title`, `bad lines are
  counted, not thrown`.
- [ ] **Step 3: Run** `npm test`. Expected: FAIL (modules missing).
- [ ] **Step 4: Implement** `logLine.ts` and `session.ts`. `you` = `role === 'user'`, not `isMeta`, every block is
  `text`, and the text does not start with `<` (system, hook and command wrappers start with a tag) and is not a
  compaction summary (`isCompactSummary` true on the record, read in `parseLogLine`). Event ids are
  `${sessionId}:${line uuid or index}`.
- [ ] **Step 5: Run** `npm test`. Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "Log lines become a bounded session timeline with results under their tools"`.

### Task 3: Status files, state and the view model

**Files:**
- Create: `src/core/status.ts`, `src/core/state.ts`, `src/core/viewModel.ts`
- Test: `test/unit/status.test.ts`, `test/unit/state.test.ts`, `test/unit/viewModel.test.ts`

**Interfaces:**
- Consumes: `SessionModel`, `SessionEvent` (task 2).
- Produces:
  ```ts
  export interface StatusRecord { pid: number; sessionId: string; cwd: string; name?: string; status: string;
    statusUpdatedAt?: number; alive: boolean }
  export function parseStatusFile(fileName: string, text: string, alive: boolean): StatusRecord | null
  export type SessionState = 'waiting for you' | 'running' | 'no result' | 'busy' | 'idle'
    | 'format not recognised'
  export interface StateView { state: SessionState; action: string; actionLong: string }
  export function deriveState(s: SessionModel, status: StatusRecord | undefined, now: number,
    o: { busyMs: number; noResultMs: number }): StateView
  export function formatAge(ms: number): string          // <60 s "12s", <60 min "14m", else "2h"; negative "0s"
  export function claudeProjectSlug(cwd: string): string // every char outside [A-Za-z0-9] → "-"
  export interface SessionRow { key: string; machineId: string; folder: string; branch: string; title: string;
    state: SessionState; age: string; action: string; said: string }
  export interface DetailView { /* row fields */ actionLong: string; sid: string; host: string;
    events: DetailEvent[] /* newest first */ }
  export interface DetailEvent { id: string; time: string; label: string; text: string; output?: string;
    outputLines: number; note: string; noteKind: 'ok' | 'failed' | 'running' | 'no result' | 'agent' | '' }
  export function summaryLine(rows: SessionRow[], windowMinutes: number): string
  export function statusBarText(rows: SessionRow[]): string
  ```
- `summaryLine`: `"<n> sessions active in the last hour · <b> busy · <w> waiting for you · <r> with no result"`;
  `last hour` becomes `last <m> minutes` when `windowMinutes !== 60`; `busy` counts `running` and `busy`.
  `statusBarText`: `"Agent Lupe: <b> busy · <w> waiting · <r> with no result"`.
- State texts: `running` action `<tool>  <toolText>`; `no result` actionLong
  `No result for <age>: still running, or waiting (no status file to tell)`; `waiting for you` actionLong
  `Waiting for you: <tool> <toolText>` (or `Waiting for you` with no pending tool); `busy` action `thinking…`;
  `idle` action `idle`; `format not recognised` action `format not recognised (Claude Code <version>)`.

- [ ] **Step 1: Write tests** with the spec's rules, first match wins: `status waiting beats a pending tool`,
  `pending tool under 30 s is running`, `pending tool at 30 s is no result`, `a pending tool beats status idle`,
  `status busy is busy`, `last event under 30 s is busy`, `otherwise idle`, `a dead pid's status is ignored`,
  `a subagent's pending tool makes the parent's action agent: <text>` (parent pending `Task` whose subagent has
  newer events: action starts `agent: `; parent is `no result` only when the subagent's own tool is pending ≥ 30 s),
  `format not recognised when more than half of the last 20 lines failed`, `formatAge` cases `0, 59_000, 60_000,
  3_599_000, 3_600_000, -5_000` → `0s, 59s, 1m, 60m, 1h, 0s`, `slug` cases `c:\git\OrcaScreen` →
  `c--git-OrcaScreen`, `/home/ci/git/OrcaScreen` → `-home-ci-git-OrcaScreen`, `C:\Users\A B\repo` →
  `C--Users-A-B-repo`, `parseStatusFile ignores names not matching ^\d+\.json$ and bad JSON`, `summaryLine`
  for 60 and 30 minutes, `long replies keep full text` (the view model never cuts; cutting is the webview's).
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules. Ages are computed from `now` passed in (the remote clock for remote
  sessions, task 6).
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Each session gets a state, an action and a view model the screens draw"`.

### Task 4: Reading log files locally

**Files:**
- Create: `src/core/cursor.ts`, `src/node/local.ts`
- Test: `test/unit/cursor.test.ts`, `test/unit/local.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export class FileCursor {
    constructor(o: { tailBytes: number; maxLineBytes: number })   // 2_097_152, 4_194_304
    plan(size: number): { start: number; reset: boolean }          // first sight: max(0, size - tailBytes);
                                                                   // shrink: reset + tail again
    feed(chunk: Uint8Array): string[]                              // complete lines, UTF-8 decoded per line
    offset: number
  }
  export interface SourceEvents { line(file: string, line: string): void; reset(file: string): void;
    status(rec: StatusRecord): void; statusGone(pid: number): void; clock(nowMs: number): void;
    state(s: { kind: 'connected' | 'connecting' | 'unreachable'; reason?: string; retryInSec?: number }): void }
  export class LocalSource { constructor(o: { configDir: string; windowMinutes: number; excludeSlugs: () =>
    Set<string>; events: SourceEvents; pollMs?: number }); start(): void; stop(): void }
  ```
- `LocalSource` opens files with `fs.open(path, 'r')` (Node opens with sharing on Windows), reads the planned range,
  closes at once; never writes. First read after `start` of a file started mid-file drops the first partial line.
  `alive` = `process.kill(pid, 0)` not throwing (`EPERM` counts as alive).

- [ ] **Step 1: Write tests.** `cursor.test.ts`: `first sight starts 2 MB from the end`, `small files start at 0`,
  `partial line waits for its newline`, `multibyte character split across chunks` (split `"привет 🚀"` mid-
  sequence), `a line over 4 MB is skipped and reading continues`, `a file that shrinks resets`, `a start mid-file
  drops the first partial line`. `local.test.ts` (temp dir as config dir): `emits lines appended after start`
  (append, wait ≤ 4 s), `skips files older than the window` (set mtime with `fs.utimesSync`), `skips excluded
  slugs`, `reads only <digits>.json in sessions and never opens .key` (put `123.json` and `123.abc.key`; spy on
  `fs.open` / `fs.promises.open` and assert no `.key` path), `reports a status file whose pid is dead as not alive`,
  `a missing config folder emits nothing and no error`, `writes nothing` (snapshot the tree's mtimes before and
  after).
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `cursor.ts` (split on byte `0x0A`, keep the remainder as bytes, decode each complete
  line with `TextDecoder`) and `local.ts` (`fs.watch(configDir, { recursive: true })` where supported, wrapped in
  try, plus the poll; subagent files under `<session>/subagents/` included).
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Local logs are read incrementally from their last 2 MB, never written"`.

### Task 5: The remote collector and its frames

**Files:**
- Create: `remote/collect.sh`, `remote/collect.ps1`, `src/core/frames.ts`, `src/node/collector.ts`
- Test: `test/unit/frames.test.ts`, `test/unit/collect.test.ts`

**Interfaces:**
- The protocol, one frame per line, fields separated by one space, paths and payloads base64 (standard, no
  newlines):
  ```
  HELLO 1 <posix|windows>
  CLOCK <epoch ms>
  FILE <path b64> <size> <mtime ms>
  RESET <path b64>
  DATA <path b64> <offset> <payload b64>      payload ≤ 196,608 bytes before encoding
  STATUS <pid> <0|1 alive> <json b64>
  GONE <pid>
  END                                          one collection cycle done
  ERR <message b64>
  ```
- Produces: `class FrameParser { push(chunk: Uint8Array): Frame[] }` (`Frame` is the union of the above, paths and
  payloads decoded to `string` / `Uint8Array`); `buildCollector(os: 'posix' | 'windows', p: { windowMinutes:
  number; tailBytes: number; maxLineBytes: number; intervalSec: number; excludeSlugs: string[] }): string`: the
  script text with a parameter header prepended (`AL_WINDOW=60` … for sh; `$AL_WINDOW = 60` … for PowerShell;
  slugs validated against `^[A-Za-z0-9-]+$` before they are written).
- The scripts loop forever: every `intervalSec`, `CLOCK`, then for each `projects/*/*.jsonl` and
  `projects/*/*/subagents/*.jsonl` changed in the window and not under an excluded slug: `FILE`, then `RESET` /
  `DATA` per the same rules as `FileCursor.plan`; for each `sessions/<digits>.json`: `STATUS` (liveness by
  `kill -0` / `Get-Process -Id`), `GONE` for one seen before and now missing; then `END`. They read only those
  files. The config folder is `$CLAUDE_CONFIG_DIR`, else `$HOME/.claude` (`$env:USERPROFILE\.claude`). A missing
  folder yields cycles with only `CLOCK` and `END`.

- [ ] **Step 1: Write tests.** `frames.test.ts`: every frame type round-trips, `a frame split across pushes`,
  `DATA chunks split a line` (two DATA frames that together carry one JSONL line give one line through
  `FileCursor`), `bad frames become ERR, the stream continues`. `collect.test.ts` runs the real script with
  `HOME` (and `USERPROFILE`) set to a temp dir: on Linux and macOS `sh -s` with `buildCollector('posix', …)` on
  stdin; on Windows `powershell -NoProfile -Command -` with the `windows` script (skip the other with
  `{ skip: … }`). Cases: `an empty home gives CLOCK and END`, `a new log yields FILE and DATA with its bytes`,
  `appended bytes arrive in the next cycle`, `a shrunk file yields RESET`, `excluded slugs are not read`,
  `.key files are never named in the output`, `a 3 MB log sends only its last 2 MB`, `a path with spaces`.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** the parser, the builder and both scripts. sh: POSIX only (`find`, `wc -c`, `tail -c`,
  `head -c`, `base64 | tr -d '\n'`, `kill -0`), no bash-isms, passes `shellcheck`. PowerShell: 5.1-compatible,
  `[IO.File]::Open(path, 'Open', 'Read', 'ReadWrite, Delete')`.
- [ ] **Step 4: Run** `npm test` and `shellcheck remote/collect.sh`. Expected: PASS, no findings.
- [ ] **Step 5: Commit** `git commit -m "A collector script reads a machine's logs and streams them as frames"`.

### Task 6: SSH connections

**Files:**
- Create: `src/node/ssh.ts`, `test/fake-ssh.mjs`
- Test: `test/unit/ssh.test.ts`

**Interfaces:**
- Consumes: `FrameParser`, `buildCollector` (task 5), `SourceEvents` (task 4).
- Produces: `class SshSource { constructor(o: { target: string; sshPath: string; configFile?: string;
  collector: (os: 'posix' | 'windows') => string; osHint?: 'posix' | 'windows'; events: SourceEvents;
  onOsDetected?: (os) => void; spawn?: typeof child_process.spawn; backoffMs?: number[] }); start(): void;
  stop(): void }` (the same `start` / `stop` shape as `LocalSource`, which the hub of task 9 relies on) and `sshArgs(target: string, configFile: string | undefined, command: string): string[]`
  (exactly the Global Constraints order) and `classifySshError(stderr: string, target: string): string`.
- OS detection: try `sh -s` unless `osHint` is `windows`; if the process exits before `HELLO` with stderr matching
  `/is not recognized|not found|No such file/`, try `powershell -NoProfile -Command -`, then report
  `onOsDetected`.
- Error reasons, by stderr: `Permission denied` → `auth failed`; `Host key verification failed` →
  `host key not trusted: run "ssh <target>" once in a terminal`; `timed out` → `timed out`;
  `Could not resolve hostname` → `unknown host`; otherwise the last non-empty stderr line, cut to 120 characters.
  Unreachable state carries `retryInSec` from the backoff (5, 15, 30, 30, …); `stop` kills the process and
  cancels retries; a frame resets the backoff.

- [ ] **Step 1: Write `test/fake-ssh.mjs`**: parses the ssh arguments, asserts the fixed options and `--` are
  present, then runs the remote command locally with stdin passed through. Env `FAKE_SSH_MODE` makes it fail like
  ssh: `auth` (stderr `Permission denied (publickey).`, exit 255), `hostkey`, `timeout`, `nosh` (exit 127 with
  `sh: not found` for `sh -s`, then run PowerShell).
- [ ] **Step 2: Write tests:** `sshArgs puts -- before the target`, `rejects a target starting with -`,
  `connects and streams lines through to SourceEvents` (fake ssh, temp HOME with a log),
  `auth failure is reported as auth failed with retry in 5`, `backoff goes 5, 15, 30, 30`, `stop ends the
  process and its retries`, `falls back to powershell when sh is missing` (Windows runner only),
  `a machine with no Claude folder is connected with no sessions`, `remote clock is forwarded`.
- [ ] **Step 3: Run** `npm test`. Expected: FAIL.
- [ ] **Step 4: Implement** `ssh.ts`.
- [ ] **Step 5: Run** `npm test`. Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "Each connected machine streams its logs over its own ssh process"`.

### Task 7: Machines and projects

**Files:**
- Create: `src/core/hosts.ts`, `src/core/registry.ts`
- Test: `test/unit/hosts.test.ts`, `test/unit/registry.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function parseSshConfigHosts(text: string, readInclude: (pattern: string) => string[]): string[]
  export function parseRemoteFolder(uri: string): { host: string; path: string } | null
  export function isValidTarget(s: string): boolean
  export interface Memento { get<T>(key: string, fallback: T): T; update(key: string, v: unknown): Thenable<void> }
  export interface Machine { id: string; label: string; target?: string; kind: 'local' | 'ssh-config' | 'recent'
    | 'added'; connected: boolean }
  export interface Project { machineId: string; path: string; watched: boolean; added: boolean }
  export class Registry {
    constructor(store: Memento)
    setDiscovered(m: { sshConfig: string[]; recent: { host: string; path: string }[]; added: { target: string;
      label?: string }[] }): void
    machines(): Machine[]                 // local first, then by label; duplicates merged by target
    projects(machineId: string, seenCwds: string[]): Project[]
    connect(id: string): void; disconnect(id: string): void
    watch(machineId: string, path: string): void; unwatch(machineId: string, path: string): void
    addProject(machineId: string, path: string): void; removeProject(machineId: string, path: string): void
    excludedSlugs(machineId: string): Set<string>
    recentFolders(machineId: string): string[]   // for the Add project… picker
    onDidChange: (fn: () => void) => () => void
  }
  ```
- Rules: `local` starts connected, every other machine disconnected; the connected set, unwatched projects and
  added projects persist under keys `agentLupe.connected`, `agentLupe.unwatched`, `agentLupe.projects`. A project
  row exists when it has a session in the window, was added by hand, or is unwatched. Recent folders appear only in
  the Add project… picker (so a long recent list does not flood the tree). `Include` in ssh config: `~` expanded,
  relative to `~/.ssh`, `*` globs allowed, depth ≤ 5. Host lines with `*`, `?` or `!` are skipped.

- [ ] **Step 1: Write tests:** `ssh config hosts, skipping patterns`, `Include is followed and cycles stop at
  depth 5`, `plain ssh-remote authority`, `hex-encoded ssh-remote authority with user` (encode
  `{"hostName":"ubuntu-ci-2","user":"ci"}` → `ci@ubuntu-ci-2`), `non-ssh remote URIs are ignored`,
  `isValidTarget` (accepts `ci@ubuntu-ci-2`, `host:2222`, `[::1]`; rejects `-oProxyCommand=x`, `a b`, `a;b`),
  `local starts connected, others disconnected`, `connect persists across a new Registry on the same store`,
  `unwatch excludes slug` (unwatch `C:\Users\A B\repo` → `excludedSlugs` contains `C--Users-A-B-repo`),
  `an unwatched project stays listed`, `recent folders are not tree rows`, `same host from config and recent is one
  machine`.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Machines and projects come from VS Code's SSH setup and can be watched"`.

### Task 8: Update the approved mock (lead session, with the owner)

Not for a subagent: the lead session updates the canvas at https://claude.ai/artifact/XeoHW7qnodVv3Td8z58ebL and
copies the result to `docs/mock/approved-mock.dc.html`.

- [ ] **Step 1:** Change the sidebar to machine → project → session: machine rows with a Connect / Disconnect
  button and the connection note; project rows (folder path, session count) with Watch / Unwatch, greyed when
  unwatched; the title bar buttons Add machine…, Add project…, Refresh, Settings; the name `AGENT LUPE`; the
  `waiting for you` state in orange (from the status file) beside `no result`; the summary line of task 3.
- [ ] **Step 2:** The owner approves the updated mock. Tasks 10 and 11 start only after this.
- [ ] **Step 3: Commit** the copied mock: `git commit -m "The mock shows machines, projects and their controls"`.

### Task 9: The session hub and the extension's wiring

**Files:**
- Create: `src/extension/hub.ts`, `src/core/alerts.ts`; Modify: `src/extension/extension.ts`, `package.json` (commands, menus, the `agentLupe.notify` setting)
- Test: `test/unit/hub.test.ts`, `test/unit/alerts.test.ts`

**Interfaces:**
- Consumes: tasks 2–7.
- Produces: `class SessionHub { constructor(o: { registry: Registry; settings: () => Settings;
  sourceFactory: (m: Machine) => { start(): void; stop(): void } ; now: () => number });
  sidebar(): SidebarView; detail(key: string): DetailView | undefined; onDidChange(fn): Disposable; dispose() }`
  where `SidebarView = { summary: string; statusBar: string; machines: { machine: Machine; note: string;
  noteKind: 'ok' | 'error'; projects: { project: Project; sessions: SessionRow[] }[] }[] }`. Session keys are
  `${machineId}|${sessionId}`. Change events are coalesced to at most one per 250 ms. Sessions with no event in the
  window and no live status file are dropped from memory.
- Commands (in `package.json` and registered): `agentLupe.refresh`, `agentLupe.addMachine` (input box, validated
  by `isValidTarget`, writes `agentLupe.hosts`), `agentLupe.addProject` (quick pick of connected machines, then of
  `recentFolders` plus "Enter a path…"), `agentLupe.connect`, `agentLupe.disconnect`, `agentLupe.watch`,
  `agentLupe.unwatch`, `agentLupe.remove`, `agentLupe.openSession`, `agentLupe.openSettings`. Status bar item:
  `statusBarText`, click runs `workbench.view.extension.agentLupe`.
- Notifications (spec, *Notifications*): `src/core/alerts.ts` exports `class AlertTracker { update(rows: { key: string;
  state: string; title: string; machine: string; action: string }[], mode: 'waiting' | 'waitingAndNoResult' | 'off'):
  Alert[] }` with `Alert = { keys: string[]; message: string; detail: string }`: it remembers each key's last state
  and returns at most one alert per call (one entry: the single-session message; several: "Agent Lupe: N agents are
  waiting for you"). The hub calls it on each coalesced change; `extension.ts` shows each alert with
  `showWarningMessage(message, { detail }, 'Open', "Don't notify")`, and sets the status bar item's
  `backgroundColor` to `statusBarItem.warningBackground` while any watched session is waiting.
- `extension.ts` reads `_workbench.getRecentlyOpened` (guarded: if the command fails, no recent folders),
  `remote.SSH.configFile`, `remote.SSH.path`, and remembers each machine's detected OS in `globalState`.

- [ ] **Step 1: Write tests** (fake sources pushing lines): `sessions group by machine and project`,
  `disconnect stops the machine's source and empties it`, `unwatch restarts the source with the slug excluded`,
  `coalesces bursts into one change`, `drops sessions outside the window`, `remote ages use the remote clock`.
  `alerts.test.ts`: `entering waiting alerts once`, `staying waiting does not alert again`, `leaving and re-entering
  alerts again`, `several entries give one combined alert`, `sessions already waiting at start alert together`,
  `no result alerts only in waitingAndNoResult`, `off never alerts`, `unwatched or disconnected sessions never
  alert` (the hub passes only watched, connected rows).
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `hub.ts` and the wiring.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "The extension tracks every connected machine's sessions in one place"`.

### Task 10: The sidebar

**Files:**
- Create: `src/extension/sidebar.ts`, `src/webview/sidebar.ts`, `src/webview/dom.ts`, `media/sidebar.css`,
  `test/fixtures/demo-home/.claude/**` (invented sessions resembling the mock's: two projects, one session waiting
  with a status file saying `waiting`, one running a test, one idle, one with a subagent; tasks 11–13 reuse it)
- Test: `test/unit/webviewMessages.test.ts`

**Interfaces:**
- Consumes: `SidebarView` (task 9).
- Produces: `validateSidebarMessage(m: unknown): SidebarMessage | null` with `SidebarMessage =
  { type: 'open'; key: string } | { type: 'connect' | 'disconnect' | 'remove'; machineId: string } |
  { type: 'watch' | 'unwatch' | 'removeProject'; machineId: string; path: string }`; `dom.ts` exports
  `el(tag: string, attrs: Record<string,string>, ...children: (Node | string)[]): HTMLElement` (strings become text
  nodes).
- Matches the approved mock of task 8 exactly; colours from VS Code theme variables
  (`--vscode-sideBar-background`, `--vscode-list-hoverBackground`, `--vscode-charts-green/orange/red`, …).
  Row context menus via `data-vscode-context` and `contributes.menus["webview/context"]`. The webview keeps
  expanded/collapsed machines in `vscode.setState`.

- [ ] **Step 1: Write tests** for `validateSidebarMessage`: accepts each valid shape; rejects unknown types,
  missing fields, non-string values, keys over 512 characters.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** the provider (CSP and nonce per Global Constraints, full view posted on each hub
  change) and the webview script (`el` only; no `innerHTML` anywhere in `src/webview`).
- [ ] **Step 4: Add** to `manifest.test.ts`: `no innerHTML or eval in src/webview`, `the CSP has no remote
  source`. Run `npm test`. Expected: PASS.
- [ ] **Step 5: Check by eye** in an Extension Development Host (`F5`) against the mock, side by side, with fixture
  data (`CLAUDE_CONFIG_DIR=test/fixtures/demo-home/.claude`), in a dark and a light theme.
- [ ] **Step 6: Commit** `git commit -m "The sidebar shows machines, projects and sessions as the mock does"`.

### Task 11: The session detail tab

**Files:**
- Create: `src/extension/detail.ts`, `src/webview/detail.ts`, `media/detail.css`
- Test: `test/unit/detailFormat.test.ts`

**Interfaces:**
- Consumes: `DetailView` (task 3), `SessionHub.detail` (task 9), `dom.ts` (task 10).
- Produces: `collapseReply(text: string, max = 260): { shown: string; cut: boolean }` (cuts at the last whitespace
  before 260 and appends ` …`) and `collapseOutput(text: string, lines = 4): { shown: string; total: number;
  cut: boolean }` (last 4 lines), both in `src/webview/detail.ts` and exported for tests.
- One panel per session key (`agentLupe.openSession` focuses an existing one), title `<folder> · <machine>`. Updates
  arrive as the full `DetailView`; the webview re-renders keeping scroll position and the set of expanded event ids
  (`vscode.setState`). Links `Show the whole reply` / `Show less`, `Show all <n> lines of output` / `Show less`.

- [ ] **Step 1: Write tests:** `short replies are not cut`, `a long reply is cut at a word with …`,
  `output of 4 lines is not cut`, `long output shows its last 4 lines and the total`.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** panel and webview.
- [ ] **Step 4: Run** `npm test`. Expected: PASS. **Check by eye** against the mock with fixture data.
- [ ] **Step 5: Commit** `git commit -m "Each session opens in a tab with its full replies and command output"`.

### Task 12: Integration tests in real VS Code

**Files:**
- Create: `test/integration/run.js`, `test/integration/suite.js` (reusing task 10's `test/fixtures/demo-home`)
- Modify: `package.json` (`test:integration`, devDependency `@vscode/test-electron`), `.github/workflows/build.yml`

- [ ] **Step 1: Write `run.js`** after worktree-hopper's: copies `demo-home` to a temp dir, launches VS Code
  (`VSCODE_VERSION`, default stable) with `CLAUDE_CONFIG_DIR` set to it, `agentLupe.sshPath` set to
  `node test/fake-ssh.mjs` via a wrapper script, and `--disable-extensions`.
- [ ] **Step 2: Write `suite.js`:** `the view container and sidebar register`, `the extension activates when the view
  opens`, `local sessions from the fixtures appear in the hub`, `openSession opens a detail tab titled
  <folder> · this PC`, `connect on an added machine streams its sessions through fake ssh`, `disconnect stops it`,
  `no file under the config dir changed`.
- [ ] **Step 3: Run** `npm run build && npm run test:integration` (under `xvfb-run -a` on Linux). Expected: PASS.
- [ ] **Step 4: Add** worktree-hopper's `integration` job matrix to `build.yml` (`ubuntu 1.85.0`, `ubuntu stable`,
  `windows stable`, `macos stable`), needing `unit`. Push; expected: all green.
- [ ] **Step 5: Commit** `git commit -m "Integration tests run the extension in VS Code on three systems"`.

### Task 13: Store listing and docs

**Files:**
- Create: `MARKETPLACE.md`, `README.md`, `images/screenshot.png`; Modify: `CHANGELOG.md`,
  `test/unit/manifest.test.ts` (drop the `todo`)

- [ ] **Step 1: Write `MARKETPLACE.md`** in worktree-hopper's shape: badges (Build, Marketplace version and installs,
  Open VSX, tested on, MIT) for `NikolayChernuha.agent-lupe`; one-line pitch; screenshot; *Why*; *Features*
  (machines, connect, watch, states with the waiting rule, detail tab); *Connecting machines* (uses Remote-SSH's
  hosts and keys, BatchMode, trusting a host key once in a terminal, Windows hosts need OpenSSH server and
  PowerShell); *What it reads and sends* (the files of Global Constraints, nothing else, no network but your ssh,
  never `.key` files); *Settings* table with every `agentLupe.*` setting; *Limitations* (Claude Code's log format is
  internal and may change; thinking is not stored; a reply appears when complete); *Not affiliated with
  Anthropic*; *Feedback*.
- [ ] **Step 2: Make the screenshot** from fixture data only (task 10's development host, 1280×800, dark theme,
  sidebar plus a detail tab), save as `images/screenshot.png`. No real session content.
- [ ] **Step 3: Write `README.md`**: the listing's summary, then development (`npm ci`, `npm test`, `F5`,
  integration tests) and the release procedure of task 14.
- [ ] **Step 4: Run** `npm test`. Expected: PASS (every setting documented).
- [ ] **Step 5: Commit** `git commit -m "The store listing says what Agent Lupe shows, reads and sends"`.

### Task 14: Release automation

**Files:**
- Create: `scripts/release-guard.sh`, `scripts/release.sh`, `test/unit/releaseGuard.test.ts`
- Modify: `.github/workflows/build.yml`

- [ ] **Step 1: Copy** worktree-hopper's `release-guard.sh`, `release.sh` and their test, renamed for
  `agent-lupe`; the vsix name is `agent-lupe-<version>.vsix`.
- [ ] **Step 2: Complete `build.yml`** with worktree-hopper's `guard`, `package` (dev `.vsix` artifact on non-tag
  pushes), `release` (GitHub release with the CHANGELOG section), `publish-openvsx` (environment `openvsx`,
  `npx --yes ovsx@1.3.0 publish agent-lupe-*.vsix --trusted-publishing`) and `publish-marketplace` (environment
  `marketplace`, `npx --yes @vscode/vsce@4.1.0 publish --oidc --packagePath agent-lupe-*.vsix`) jobs; `npm run
  build` before every `vsce package`; `vsce package --readme-path MARKETPLACE.md`.
- [ ] **Step 3: Set up the repo** with `gh api` (the owner's repo; this changes settings, not code): environments
  `openvsx` and `marketplace`, each with a custom deployment policy allowing tags `v*` only; rulesets `protect main`
  (deletion, non_fast_forward on the default branch) and `protect release tags` (deletion, update on
  `refs/tags/v*`), the same as worktree-hopper's. Check with the commands used to read worktree-hopper's.
- [ ] **Step 4: Run** `npm test` and push. Expected: green, a `agent-lupe-dev-vsix` artifact on the run.
- [ ] **Step 5: Commit** `git commit -m "Tagged versions are guarded, released and published to both stores"`.

### Task 15: Acceptance and the first release

- [ ] **Step 1: Install** the dev `.vsix` from task 14 in the owner's VS Code. Check on real machines: this PC's
  sessions appear; connect `ubuntu-ci-2` (from the owner's SSH config); its sessions appear within ~3 s of a
  session writing; a session waiting on a permission prompt shows `waiting for you`; unwatch a project and its
  sessions go; disconnect and the ssh process ends (`ssh` gone from the process list); restart VS Code and the
  choices are kept; nothing under either `~/.claude` changed (compare mtimes of a non-active file).
- [ ] **Step 2: Owner steps** (the owner, in the web UIs; nothing here can do them): on the Visual Studio
  Marketplace, for publisher `NikolayChernuha`, add trusted publishing for repo `Niko412/agent-lupe`, workflow
  `build.yml`, environment `marketplace`; on Open VSX, namespace `NikolayChernuha`, the same with environment
  `openvsx`. Use worktree-hopper's settings there as the model. If either store needs the extension to exist
  before trusting a workflow, the owner publishes `0.1.0` once by hand from the CI's `.vsix`.
- [ ] **Step 3: Release** `0.1.0`: CHANGELOG entry final, `scripts/release.sh`, then `gh run watch`. Expected: guard,
  tests, release and both publish jobs green.
- [ ] **Step 4: Verify** the listings show `Agent Lupe` with the icon and screenshot on both stores, and that
  installing from the Marketplace in a clean VS Code profile works.
