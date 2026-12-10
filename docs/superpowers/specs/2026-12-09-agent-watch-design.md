# Agent Lupe: design

Date: 2026-12-09. Status: draft for approval. Published as **Agent Lupe** (the owner, 2026-12-09; "Lupe" is
German for magnifying glass; "Agent Watch" and "AgentWatch" are taken on the VS Code Marketplace, and "Agent Lupe"
was free on both stores that day). Extension id `<publisher>.agent-lupe`, settings prefix `agentLupe`. The repo
folder keeps its working name, `agent-watch`.

**Icons** (the owner's, 2026-12-09, at the repo root):

- `icon.png` (1312×1199, transparent, flat robot with a magnifying glass): the store icon is made from it by trimming
  to its content, centring on a square transparent canvas with a small margin, and scaling to 256×256 (the stores
  show it at 128).
- `code-side-icon.png` (an outline robot with a magnifying glass, light grey on a dark glow): the shape for the
  activity-bar and view icon. VS Code needs that icon as a single-colour SVG on transparent ground, which it tints
  itself, so the builder redraws this shape as an SVG (24×24 viewBox, strokes about 1.5 px, `currentColor`) instead
  of using the PNG. The PNG stays as the reference.

## Intent

People who run several Claude Code sessions at once, on their own PC and on other machines they reach over SSH,
cannot see what each one is doing without switching to it. Agent Lupe is a VS Code extension that shows every
session in one sidebar: what it is doing right now, and, for the one you pick, everything it said and did.

It only reads the logs Claude Code already writes. It never talks to the sessions, never calls an AI, and sends
nothing anywhere except over the SSH connections the user configures.

The owner wants it published on the Visual Studio Marketplace and Open VSX, as a personal, MIT-licensed, public
project.

## Goals

- One sidebar listing every Claude Code session active in the last hour, on this machine and on each configured SSH
  host, grouped by machine.
- Per session: name or folder, git branch, state, time since its last event, its current action, the first line of
  the last thing it said.
- A detail view per session: its recent events newest first, with replies in full and each tool call with its input
  and output; long replies and long output collapsed with a link to expand.
- Updates within about 3 seconds of a session writing to its log.
- Works on Windows, macOS and Linux, and with remote hosts running Linux, macOS or Windows (OpenSSH server).
- Published on both stores, with a README that makes plain what it reads and that it sends nothing.

- **Machines connect and disconnect, projects are watched and unwatched** (the owner, 2026-12-09). The sidebar is a
  tree: machine → project → session. A machine is connected (its SSH reader runs) or disconnected (no process, no
  traffic). A project is watched (its sessions shown and read) or unwatched (shown greyed with a Watch button, its
  logs not read). Both choices persist across restarts.
- **Machines and projects come from what VS Code already knows** (the owner, 2026-12-09): the SSH hosts and the
  remote folders the user has opened with Remote-SSH, plus local recent folders, appear without setup. The user can
  also add a machine or a project (machine + folder path) by hand, and remove what they added.

## Non-goals (first release)

- Other agents' logs (Codex CLI, Gemini CLI, Cursor). The parser sits behind an interface so they can be added.
- Sending prompts, approving permission prompts, stopping or starting sessions.
- History, search or statistics across old sessions; token or cost accounting.
- Notifications or sounds.

## Anti-goals: it has failed if it does any of these, however well it works otherwise

- Sends any data anywhere other than the user's own SSH hosts: no telemetry, no update checks of its own, no AI calls.
- Writes to, locks or changes any file under `~/.claude` on any machine.
- Reads secrets: `~/.claude/sessions/*.key`, credentials files, or anything outside the files listed under *Sources*.
- Prompts for a password or passphrase, or makes an SSH connection to a host the user did not list in their user
  settings.
- Runs text from a log as code or as HTML: log content is untrusted.
- Slows the editor: memory and CPU stay bounded however large the logs grow.

## Approaches considered

- **Fork Kibitz** (MIT, a VS Code panel that watches Claude Code and Codex logs): rejected. Most of its code is AI
  commentary and prompt sending, which this tool must not do. On Windows with the native `claude.exe`, it starts
  `claude -p <prompt>` through `cmd.exe` with session text unescaped in the prompt, and its commentary runs an Opus
  call every 30 s per active session by default.
- **Fork vscode-cc-agent-manager** (MIT, a read-only sidebar): rejected. It refreshes every 30 s, shows no current
  action or replies, and has no remote support, so little of it would survive.
- **Agent Watch** (`csantosm.agent-watch-status`, MIT, ~1,500 lines of JS, no dependencies, no network): the closest
  in spirit, read-only and reliable on states (it reads the status file). But it is one machine per window: it runs
  workspace-side, so a Remote-SSH window watches that one remote. It has no machine list, no connect, no project
  watch, and no event timeline with replies and output (a status-bar chip and a branch-grouped tree instead). Not
  forked, since the UI and the remote model would both be replaced; its status-file and transcript handling is a
  reference, credited under its MIT licence where code is reused.
- **Session Watchtower** (`kms-labs.session-watchtower`, MIT, very active): broad (Codex, MCP switches, team boards,
  context size) and local only. It runs `claude -p /usage` and writes memo files, which this tool must not do.
- **Install SessionDeck**: not open source, so it can't be changed, and it is local only.
- **A terminal dashboard**: quick to build, but it's a separate window to keep open. The owner works in VS Code.
- **Chosen: our own VS Code extension**, read-only, reading the logs directly (the owner, 2026-12-09).

## The approved screen

The look and behaviour are approved as the mock in [`docs/mock/approved-mock.dc.html`](../../mock/approved-mock.dc.html)
(also at https://claude.ai/artifact/XeoHW7qnodVv3Td8z58ebL). Build it exactly: section order, wording, controls and
columns as the mock shows, VS Code theme colours in place of the mock's fixed dark colours. The mock's data is
invented.

- **Sidebar** (a webview view in its own activity-bar container, the outline robot-with-magnifier icon): title `AGENT LUPE` with Refresh and
  Settings buttons; a summary line (`N sessions active in the last hour · N busy · N with no result`); one group per
  machine headed by its label and connection note (`local`, `ssh ci@ubuntu-ci-2`, or in red `unreachable · <reason>,
  retrying in 30 s`); one three-line row per session as in the mock. Clicking a row opens or focuses the detail view.
- **Detail view** (a webview editor tab per session, title `<folder> · <machine>`): heading with folder, branch and a
  state badge; a line with machine, session id, time since the last event, "newest first"; the current action; then
  the events. Each event: time, a kind chip (`you`, `said`, or the tool name), the text, and for tools the result
  mark (`ok`, `failed`, `running`, `no result yet`) and output. A reply over about 260 characters shows the start and
  `Show the whole reply`; output over 4 lines shows its last 4 lines and `Show all N lines of output`.
- **Status bar**: `Agent Lupe: N busy · N with no result`; clicking it reveals the sidebar.
- **Detail footer** (corrected from the mock, 2026-12-10, R36): `Read-only. Reads ~/.claude/projects/**/*.jsonl and
  sessions/*.json on this PC and on the machines you connected, every 3 s. No AI calls, nothing written.` The mock's
  first wording ("Parses ~/.claude/projects/*.jsonl … on each SSH host in your settings") left out the status files
  and named every configured host, not the connected ones; the mock file carries the corrected text.

## Sources and what is read

On each machine, under the Claude config folder (`$CLAUDE_CONFIG_DIR` if set, else `~/.claude`):

1. `projects/<folder-slug>/<session-id>.jsonl`: one JSON object per line. Only lines with `type` `user` or
   `assistant` are events; every other `type` (there are many: `attachment`, `queue-operation`, `api-request`, …) is
   skipped, except `ai-title` (`aiTitle`), used as the session's title when there is no name. Fields used:
   `timestamp`, `sessionId`, `cwd`, `gitBranch`, `isSidechain`, `version`, and `message.content`, whose blocks are
   `text` (a reply or prompt), `tool_use` (`id`, `name`, `input`), `tool_result` (`tool_use_id`, `content`,
   `is_error`) and `thinking` (usually stored without text: show nothing for it).
2. `projects/<folder-slug>/<session-id>/subagents/agent-*.jsonl`: a subagent's log, same format. Its events appear in
   the parent's detail view, marked with an `agent` chip; they do not get their own row.
3. `sessions/<pid>.json`: written by Claude Code for each running session, with `sessionId`, `pid`, `cwd`, `name`,
   `status` (`busy`, `waiting` or `idle`; `waiting` means it needs the person's approval or answer, as the MIT
   extension `csantosm.agent-watch-status` documents and uses) and `statusUpdatedAt`. Only files matching `^\d+\.json$` are
   read: the `.key` files beside them are never opened. A session with a status file is live; its `name` is the row
   title (folder otherwise).

The log format is Claude Code's internal format, undocumented and liable to change. The parser ignores what it does
not know, never throws on a bad line, and when a session's lines stop parsing it shows that session as
`format not recognised (Claude Code <version>)` instead of dropping it.

## State

First matching rule wins:

| State | Rule |
|---|---|
| `waiting for you` | the live status file says `waiting` (orange; shown with the pending tool call, if any) |
| `running` | the last event is a `tool_use` with no `tool_result`, under 30 s old |
| `no result` | the same, 30 s or older, and no live status file says `waiting`: shown as "No result for 1m: still running, or waiting (no status file to tell)" |
| `busy` | status file says `busy`, or the last event is under 30 s old |
| `idle` | anything else |

An unknown status-file value is shown as it is. The 30 s values are settings. The approved mock's orange
`no result` state becomes `waiting for you` when the status file says so; `no result` remains for sessions without
a live status file.

Precedence and edge cases (the designer's calls, 2026-12-09):

- **`waiting` in the status file beats everything; otherwise a pending tool call beats `busy` / `idle`** in the file.
- **Subagents.** While a parent's pending `tool_use` is a subagent call (`Task` / `Agent`) and that subagent's log has
  events, the parent's state and current action follow the subagent's newest event, prefixed `agent:`. The parent
  is `no result` only if the subagent itself has a pending tool call past the limit.
- **Which sessions get a row:** those whose last event's timestamp is inside the active window, plus every session
  with a live status file (shown `idle` if quiet). A status file counts as live only if its `pid` is running: checked
  locally with `process.kill(pid, 0)`, remotely by the script (`kill -0` / `Get-Process -Id`), a check of that one
  pid and nothing else. A dead pid's file is ignored.
- **First read of a log:** only its last 2 MB, then incrementally. Titles (`ai-title` repeats through a log) and
  pending calls are found in that tail; a `tool_result` whose `tool_use` is older than the tail is dropped. A file
  that shrinks is read again from its last 2 MB. The remote script reports each file's size, and the extension asks
  for the range it wants.
- **`you` means only what a person typed:** `user` lines whose content is plain text and which are not `isMeta`,
  not system or hook text, not compaction summaries. `tool_result` blocks are folded into their tool's event.
- **Remote timestamps:** the remote script reports its own clock on each cycle; ages are computed against it.

## How it reads

- **Local**: watch the config folder with `fs.watch` plus a 3 s poll as a fallback (watching is unreliable on
  network drives and some Linux setups). Read each log incrementally from its last byte offset; a file that shrinks
  is re-read from the start.
- **Remote**: one long-lived `ssh` process per host, started with an argument array, never through a shell:
  `ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 <target> <remote command>`. The remote command
  reads a small script from stdin (`sh -s` on Linux and macOS, `powershell -NoProfile -Command -` on Windows; the
  first connection detects which: it tries `sh` and switches to PowerShell only when the machine says `sh` itself is
  missing, never on ssh's own errors, never once the machine's OS is known, and back to `sh` if PowerShell fails
  too). Nothing is installed on the remote host. Every 3 s the script finds logs and
  status files changed in the active window and prints new bytes since the offsets it holds, framed so the extension
  can tell files apart. On exit or error: mark the host unreachable with the reason (auth failed, timed out, host
  key not trusted, …) and retry with backoff (5 s, 15 s, 30 s, then every 30 s).
- **Host keys**: `BatchMode=yes` means an unknown or changed host key fails with a clear message ("run `ssh <target>`
  once in a terminal to trust it"); the extension never accepts keys itself.
- **Bounds**: keep at most 200 events per session and 64 KB of output per event (the rest dropped, marked
  `… output cut at 64 KB`); sessions with no event in the active window are dropped from memory; a single log line
  over 4 MB is skipped.

## Notifications (the owner, 2026-12-09)

The owner wants to know when an agent needs them without watching the sidebar.

- When a session on a connected machine, in a watched project, **enters** `waiting for you`, Agent Lupe shows a VS
  Code notification: "Agent Lupe: <title> on <machine> is waiting for you" with the pending action under it
  (e.g. "Bash · npm publish"), and the buttons **Open** (opens the session's detail tab) and **Don't notify**
  (sets `agentLupe.notify` to `off`).
- Once per entry: a session that stays waiting is not announced again; it is announced again only after it has
  left `waiting for you` and comes back. Several sessions entering within the same coalesced change (250 ms) give
  one notification: "Agent Lupe: 3 agents are waiting for you", whose **Open** reveals the sidebar.
- Sessions already waiting when the extension starts or a machine connects are announced once, together.
- With `agentLupe.notify` = `waitingAndNoResult`, entering `no result` is announced the same way ("… has had no
  result for 30s"). Off by default: `no result` is often just a long command.
- The status bar item turns to the warning colour while any session is waiting for you.
- Notifications are VS Code's own (`window.showWarningMessage`); nothing outside VS Code is called, no sound.

## Machines and projects

**SSH is reused as setup, not as a shared connection** (the owner, 2026-12-09). An extension cannot borrow
Remote-SSH's live tunnel. The extension uses the same hosts, config file, `ssh` executable, keys and agent as
Remote-SSH, and opens its own connection per machine the user connects. Running a part of the extension on the remote
end through an open Remote-SSH window was considered and not chosen: it works only while that window is open and
makes the extension two-part.

- **Where machines come from**: this machine (always); every concrete `Host` alias (no `*` or `?`) in the SSH config
  file Remote-SSH uses (`remote.SSH.configFile`, else `~/.ssh/config`); every host in VS Code's recently opened
  remote folders (`vscode-remote://ssh-remote+<host>/…`, from the `_workbench.getRecentlyOpened` command); and
  machines the user added. SSH runs with the same `ssh` executable (`remote.SSH.path` if set) and the same config
  file as Remote-SSH, so aliases, keys, `ProxyJump` and agent work as they do there.
- **Where projects come from**: on a connected machine, the folders that have Claude Code logs (each log's `cwd`),
  plus the recently opened folders VS Code knows on that machine, plus projects added by hand.
- **Defaults**: this machine starts connected; remote machines start disconnected until the user clicks Connect
  (never an SSH connection the user did not ask for). On a connected machine every project with a session in the
  active window is watched unless the user unwatched it.
- **Controls** (inline buttons on the tree rows, and in each row's context menu): machine: Connect / Disconnect,
  Remove (added by hand only); project: Watch / Unwatch, Remove (added by hand only); title bar: Add machine…, Add
  project…, Refresh, Settings.
- **Persisted** in the extension's global state, never in workspace settings: connected machines, unwatched and
  added projects, added machines.

## Settings (all application scope, so a workspace's `.vscode/settings.json` cannot set them)

Every setting is read from the user's own settings only (`inspect(key).globalValue`, else the default), never a
workspace's or folder's. The same holds for the other extensions' settings it reads, `remote.SSH.path` and
`remote.SSH.configFile`: without Remote-SSH installed they are undeclared, and VS Code would apply a repository's
values, letting it choose the program run as ssh or its config (final review I1, 2026-12-10).


- `agentLupe.hosts`: machines added by hand, as `{ "target": "ci@ubuntu-ci-2", "label": "ubuntu-ci-2" }`; `label`
  optional. The Add machine… command writes here. `target` is passed to `ssh` as one argument and must match
  `^[A-Za-z0-9._@:\[\]-]+$` (no leading `-`).
- `agentLupe.sshPath`: the `ssh` executable; default `remote.SSH.path`, else `ssh` from PATH.
- `agentLupe.activeWindowMinutes`: default 60.
- `agentLupe.busySeconds` / `agentLupe.noResultSeconds`: default 30 / 30.
- `agentLupe.showLocal`: default true.
- `agentLupe.notify`: when to raise a notification: `waiting` (default), `waitingAndNoResult` or `off`.
- `agentLupe.startWith`: `vscodeStart` (default: everything starts when VS Code does, so the status bar and
  notifications work before the sidebar is opened) or `sidebarOpen` (nothing is read, connected or shown until the
  sidebar first opens in that window, or one of its commands runs). A change applies at the next start.

## Extension shape

- TypeScript, bundled with esbuild, no runtime dependencies if possible (each one is a trust question for users).
- `extensionKind: ["ui"]`: it runs on the user's own machine even in a Remote-SSH window, so "this PC" means the
  machine in front of the user and SSH uses their keys and agent.
- Starts with VS Code (`onStartupFinished`, and `onView` for the sidebar), so the status bar item and notifications
  work without the sidebar ever being opened; `agentLupe.startWith` = `sidebarOpen` defers everything to the first
  opening of the sidebar (the owner, 2026-12-10, R38; final review I3).
- Webviews: strict Content-Security-Policy (no remote sources, nonce scripts only); log text is inserted as text,
  never as HTML; no links in log text are made clickable in the first release.
- Core (parsing, state, the remote reader's framing) has no `vscode` import, so it is unit-tested with plain Node.

## Tests

- Parser and state rules: unit tests on synthetic fixture lines in the real shape (above). No real session content
  in fixtures, ever: real logs hold prompts, code and secrets.
- Remote reader: the framing parser tested on recorded byte streams, including split frames and a file that shrinks;
  the sh and PowerShell scripts tested against a temporary folder on the CI runner's own OS.
- Bounds: a test feeds 10,000 events and a 100 MB output and checks memory stays capped.
- Extension: `@vscode/test-electron` smoke test that the views register and render with fixture data.
- Tests never reach the network.

## Repository, release and the stores

- Personal public GitHub repo, MIT licence, `c:\git\agent-watch` locally. Not in the OrcaScreen organisation and not
  bound by its rules.
- CI on GitHub-hosted runners: Windows, macOS and Linux run the unit tests; Linux runs the smoke test and packages
  the `.vsix`.
- Release on a `v*` tag: CI packages once and publishes the same `.vsix` with `vsce publish` and `ovsx publish`,
  using tokens stored as repository secrets. The owner creates the Marketplace publisher, the Open VSX namespace
  and both tokens; nobody publishes from a laptop.
- Store listing: 128×128 PNG icon, README (what it shows, a screenshot or GIF, setup for SSH hosts, a "What it reads
  and sends" section, limitations), CHANGELOG, LICENSE, categories `Other` and `Visualization`, keywords, repository
  and issue links, `galleryBanner`.
- **Naming and trademarks**: the name and icon must not use "Claude" or Anthropic's marks or imply affiliation. The
  description may say "for Claude Code" descriptively, and the README says it is not affiliated with Anthropic.

## Left to the builder

- Webview framework (plain TS and DOM, or a small library); the remote script's exact framing; how the detail view
  updates without losing the user's scroll position or expanded items; icon artwork.

## Open questions

- None. Publisher `NikolayChernuha` on both stores and the repo `Niko412/agent-lupe` (the owner, 2026-12-09); the
  release automation copies `Niko412/worktree-hopper`'s, trusted publishing with no secrets.
