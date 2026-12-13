# Agent Lupe

[![Build](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml/badge.svg)](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml)
[![Visual Studio Marketplace](https://img.shields.io/visual-studio-marketplace/v/NikolayChernuha.agent-lupe?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=NikolayChernuha.agent-lupe)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/NikolayChernuha.agent-lupe)](https://marketplace.visualstudio.com/items?itemName=NikolayChernuha.agent-lupe)
[![Open VSX](https://img.shields.io/open-vsx/v/NikolayChernuha/agent-lupe?label=Open%20VSX)](https://open-vsx.org/extension/NikolayChernuha/agent-lupe)
[![GitHub release](https://img.shields.io/github/v/release/Niko412/agent-lupe)](https://github.com/Niko412/agent-lupe/releases)
[![Tested on VS Code](https://img.shields.io/badge/tested%20on%20VS%20Code-1.85%20%7C%20stable-007ACC)](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml)
[![Tested on](https://img.shields.io/badge/tested%20on-Linux%20%7C%20Windows%20%7C%20macOS-555)](https://github.com/Niko412/agent-lupe/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A VS Code extension for Claude Code: one read-only sidebar showing every session on this PC and on the SSH machines
you connect, with each session's state, current action and last reply, a tab per session with everything it said
and did, and a notification when one is waiting for you. It only reads the logs Claude Code already writes, and
sends nothing anywhere except over your own `ssh` connections.

![The Agent Lupe sidebar and a session waiting for approval](images/screenshot.png)

The Marketplace listing, with every feature and setting and exactly what it reads and sends, is
[MARKETPLACE.md](MARKETPLACE.md).

Not affiliated with Anthropic.

## Screenshots

All from invented demo sessions (`test/fixtures/demo-home`).

**A notification when an agent is waiting for your approval.**

![A notification: Release 0.4 on this PC is waiting for you, with Open and Don't notify](images/usage/notification.png)

**This PC and an SSH machine side by side.** The remote machine is read over your own `ssh`; nothing is installed
on it.

![The sidebar with this PC and build-box connected, and a build-box session waiting for approval](images/usage/two-machines.png)

**A tab per session:** each tool call with its input and output, newest first.

![A session tab: a test run with no result yet, a file written and a file read](images/usage/session-tab.png)

**Subagents' work appears in their parent's tab,** marked `agent`.

![A session tab with a Task call and the subagent's Glob and Read calls marked agent](images/usage/subagent.png)

## Install

- **VS Code:** search *Agent Lupe* in the Extensions view, or
  [install from the Marketplace](https://marketplace.visualstudio.com/items?itemName=NikolayChernuha.agent-lupe).
- **Cursor, VSCodium, Windsurf:** install from [Open VSX](https://open-vsx.org/extension/NikolayChernuha/agent-lupe).
- **By hand:** download the `.vsix` from [Releases](https://github.com/Niko412/agent-lupe/releases), then
  `code --install-extension agent-lupe-X.Y.Z.vsix`.

## What is tested

Every push and pull request runs, on GitHub's hosted runners:

| Suite | Where | What |
|---|---|---|
| Unit | Node 22 on Linux, Windows and macOS | Log lines, states, the view models, incremental reading (split lines, split multi-byte characters, shrinking files), the collector scripts against a temporary folder, ssh through a fake `ssh`, machines and projects, notifications, the manifest against the code and MARKETPLACE.md, the release guard against throwaway git repositories |
| Integration | VS Code **1.85.0** (the minimum) on Linux and **stable** on Linux, Windows and macOS | A real VS Code on synthetic logs: the view registers, the extension starts with VS Code and reads the sessions before its view is opened, a detail tab opens, an added machine streams through a fake `ssh` and disconnecting stops it, and nothing under the Claude config folder changes |

Tests never reach the network, and every fixture is invented: no real session content.

After both pass, every push that is not a tag builds the `.vsix` and attaches it to the run as the
`agent-lupe-dev-vsix` artifact, kept for 14 days.

## Development

```sh
npm ci
npm run typecheck
npm test                    # unit tests
npm run build               # bundles to dist/
npm run test:integration    # downloads VS Code and runs the integration tests (needs a display; xvfb-run on Linux)
npx vsce package --readme-path MARKETPLACE.md
```

To try it by hand, press **F5** in VS Code to start the Extension Development Host. To see it on invented sessions
rather than your own, run `npm run demo-home` first: it prints a `CLAUDE_CONFIG_DIR` for a live copy of the demo
logs in `test/fixtures/demo-home`. Start the development host with that variable set, and press Ctrl+C in the
`demo-home` terminal afterwards to remove the copy.

The code: [src/core/](src/core/) (parsing, state and view models; no `vscode`, no I/O),
[src/node/](src/node/) (local and SSH readers), [src/extension/](src/extension/) (the VS Code side),
[src/webview/](src/webview/) (the sidebar and detail pages), [remote/](remote/) (the scripts sent over ssh),
[test/](test/).

## Releasing

A release is a `vX.Y.Z` tag on `main`; nothing else publishes, and nobody publishes from a laptop.

1. In an ordinary commit, bump the version (`npm version X.Y.Z --no-git-tag-version` sets `package.json` and
   `package-lock.json`) and add a `## X.Y.Z` entry at the top of `CHANGELOG.md`.
2. Run `scripts/release.sh`. It tags `origin/main` at the version `package.json` names, and pushes the tag.
3. CI's release guard (`scripts/release-guard.sh`) refuses the tag unless `package.json`, `package-lock.json` and
   the newest `CHANGELOG.md` entry carry its version, its commit is on `main`, and it is higher than every earlier
   release. After the tests pass, CI builds `agent-lupe-X.Y.Z.vsix` once and attaches it to a GitHub release with
   the CHANGELOG section.
4. CI publishes that same `.vsix` to Open VSX (`ovsx publish --trusted-publishing`, environment `openvsx`) and the
   Visual Studio Marketplace (`vsce publish --oidc`, environment `marketplace`). Both use trusted publishing through
   GitHub's OIDC token: no token or secret is stored, and both environments accept `v*` tags only.

## Contributing

This repository takes issues, but only its owner can push or open pull requests. Bug reports and ideas are welcome
in [Issues](https://github.com/Niko412/agent-lupe/issues).

## License

[MIT](LICENSE)
