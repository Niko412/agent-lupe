# Agent Lupe

[![Build](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml/badge.svg)](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml)
[![Visual Studio Marketplace](https://img.shields.io/visual-studio-marketplace/v/NikolayChernuha.agent-lupe?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=NikolayChernuha.agent-lupe)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/NikolayChernuha.agent-lupe)](https://marketplace.visualstudio.com/items?itemName=NikolayChernuha.agent-lupe)
[![Open VSX](https://img.shields.io/open-vsx/v/NikolayChernuha/agent-lupe?label=Open%20VSX)](https://open-vsx.org/extension/NikolayChernuha/agent-lupe)
[![Tested on VS Code](https://img.shields.io/badge/tested%20on%20VS%20Code-1.85%20%7C%20stable-007ACC)](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml)
[![Tested on](https://img.shields.io/badge/tested%20on-Linux%20%7C%20Windows%20%7C%20macOS-555)](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/Niko412/agent-lupe/blob/main/LICENSE)

**See what every Claude Code agent is doing, on this PC and on your SSH machines, in one read-only sidebar.**

Agent Lupe reads the logs Claude Code already writes and shows each session's state, its current action and the
last thing it said. Click a session for everything it said and did, newest first. It never talks to the agents and
sends nothing anywhere.

![The Agent Lupe sidebar and a session waiting for approval](https://raw.githubusercontent.com/Niko412/agent-lupe/main/images/screenshot.png)

## Why

If you run several Claude Code sessions at once, in a few terminals here and a few on a build box over SSH, you
cannot tell which one is busy, which one is stuck and which one is waiting for your approval without switching to
each in turn. Agent Lupe puts them all in one list, and tells you when one needs you.

## Features

- **Every machine in one sidebar.** This PC, every named host in your SSH config (patterns such as
  `Host *` are skipped), every host you opened a folder on with
  Remote-SSH, and machines you add by hand. Remote machines start disconnected: nothing connects until you click
  **Connect**.
- **Machine → project → session.** Projects are the folders with Claude Code sessions on that machine, plus the ones
  you add. **Unwatch** a project to grey it out and stop reading its logs; **Watch** brings it back. Connections,
  watched projects and added machines are remembered across restarts.
- **Each session in three lines.** Its name (or folder), git branch, state and time since its last event; what it is
  doing now (the tool call and its input); and the first line of the last thing it said. A summary line counts the
  sessions active in the last hour, and how many are busy, waiting for you and with no result.
- **States you can trust.**
  - `waiting for you` (orange): Claude Code's own status file says the session needs your approval or answer.
    Shown with the tool call it wants to run.
  - `running`: a tool call has no result yet, under 30 s old.
  - `no result`: the same, after 30 s, with no status file saying it waits: still running, or waiting (no status
    file to tell).
  - `busy`: Claude Code says it is busy, or the session wrote to its log in the last 30 s.
  - `idle`: anything else.
- **A tab per session.** Click a session to open it in an editor tab: folder, branch and state, the current action,
  then its recent events newest first. Your prompts (`you`), its replies (`said`) and each tool call with its input,
  result (`ok`, `failed`, `running`, `no result yet`, `needs approval`) and output. Subagents' events appear in
  their parent's tab, marked `agent`. A long reply shows its start and **Show the whole reply**; long output shows
  its last 4 lines and **Show all N lines of output**.
- **A notification when an agent waits for you.** When a session enters `waiting for you`, VS Code shows
  "Agent Lupe: *session* on *machine* is waiting for you", with the tool call it wants to run. **Open** opens its
  tab; **Don't notify** turns notifications off. Each wait is announced once; several at once give one notification
  ("Agent Lupe: 3 agents are waiting for you"), whose **Open** shows the sidebar. Only connected machines and watched
  projects notify. No sound, nothing outside VS Code.
- **A status bar item**: `Agent Lupe: N busy · N waiting · N with no result`, in the warning colour while a session
  waits for you. Click it to show the sidebar.
- **Live.** Updates within about 3 seconds of a session writing to its log.

## Connecting machines

Agent Lupe uses the SSH setup you already have for Remote-SSH: the same config file (`remote.SSH.configFile`, else
`~/.ssh/config`), the same `ssh` program (`remote.SSH.path`, else `ssh` from your PATH), and so the same keys, agent
and `ProxyJump`. It opens its own connection to each machine you connect; it cannot share Remote-SSH's.

- **It never asks for a password or passphrase.** SSH runs with `BatchMode=yes`, so a machine you can't reach with
  a key or an agent shows as `unreachable · auth failed` and is retried (after 5 s, 15 s, 30 s, then every 30 s).
- **Trust a new host key once, in a terminal.** Agent Lupe never accepts a host key itself: an unknown or changed
  key shows `host key not trusted: run "ssh <machine>" once in a terminal`. Do that, then it connects.
- **Nothing is installed on the remote machine.** A small script is sent over the connection on each connect and
  read by `sh` on Linux and macOS, or by `powershell` on Windows.
- **Windows machines** need the OpenSSH server and Windows PowerShell.
- **Add machine…** (the `+` in the sidebar title) takes an alias, a host or `user@host`.

## What it reads and sends

On each machine you connect, it reads only these files in Claude Code's config folder (`$CLAUDE_CONFIG_DIR` if
set, else `~/.claude`):

- `projects/**/*.jsonl`: the session logs, and their subagents' logs. A log is first read from its last 2 MB, then
  only what is added.
- `sessions/<digits>.json`: the status file of each running session. Whether its process is still running is
  checked for that one process id only.

It never opens the `.key` files beside the status files, credentials or anything else there, and it never writes,
locks or renames anything in that folder. On this PC it also reads your SSH config file (for the list of machines)
and VS Code's list of recently opened folders.

It sends nothing. No telemetry, no update checks of its own, no AI calls. The only network traffic it makes is the
`ssh` connections to the machines you connect. Log text is shown as text, never run as code or HTML, and links in
it are not clickable.

## Settings

Agent Lupe reads every setting below, and Remote-SSH's `remote.SSH.path` and `remote.SSH.configFile`, from your user
settings only, so a workspace's `.vscode/settings.json` cannot set them.

| Setting | Default | What it does |
|---|---|---|
| `agentLupe.hosts` | `[]` | Machines added by hand, as `{ "target": "ci@ubuntu-ci-2", "label": "ubuntu-ci-2" }`. `target` is passed to `ssh` (an alias, a host or `user@host`); `label` is optional. **Add machine…** writes here. |
| `agentLupe.sshPath` | `""` | The `ssh` program. Empty uses `remote.SSH.path`, then `ssh` from your PATH. |
| `agentLupe.activeWindowMinutes` | `60` | A session is listed while its log changed within this many minutes (or while Claude Code's status file says it is running). |
| `agentLupe.busySeconds` | `30` | A session shows as `busy` while its log changed within this many seconds. |
| `agentLupe.noResultSeconds` | `30` | A tool call with no result after this many seconds shows as `no result`. |
| `agentLupe.showLocal` | `true` | Show the sessions on this PC. |
| `agentLupe.notify` | `waiting` | `waiting`: notify when a session starts waiting for you. `waitingAndNoResult`: also when a tool call has had no result for the no-result time. `off`: never notify. |
| `agentLupe.startWith` | `vscodeStart` | `vscodeStart`: Agent Lupe starts with VS Code, so the status bar item and notifications work before you open the sidebar. `sidebarOpen`: it starts when you first open its sidebar in a window, and reads nothing until then. A change takes effect the next time VS Code starts. |

## Limitations

- Claude Code's log format is internal and undocumented, and may change with any Claude Code release. Lines it does
  not understand are skipped; a session whose lines stop parsing shows `format not recognised (Claude Code
  <version>)` instead of disappearing.
- Thinking is not shown: Claude Code usually stores it in the log without its text.
- A reply appears when it is complete, not while it is being written.
- It shows; it does not act. It cannot answer a prompt, approve a tool call, or stop or start a session.
- At most 200 events per session and 64 KB of output per event are kept; older events and longer output are
  dropped (`… output cut at 64 KB`).

## Requirements

- VS Code 1.85 or newer.
- For remote machines: `ssh` on this PC, key or agent sign-in to the machine, and `sh` (Linux, macOS) or Windows
  PowerShell (Windows) there.

## Not affiliated with Anthropic

Agent Lupe is an independent, open source extension for Claude Code. It is not made, endorsed or supported by
Anthropic. Claude and Claude Code are Anthropic's trademarks.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/Niko412/agent-lupe/issues).
