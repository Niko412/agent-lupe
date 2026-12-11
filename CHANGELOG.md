# Changelog

## 0.1.1

- With several VS Code windows open, Connect and Disconnect in one window now apply in all of them within about 3 s.
  Before, the other windows showed the Disconnect button but never connected, so the machine's row said
  `disconnected` and showed none of its sessions. Watch, Unwatch and Add project now apply across windows too.

## 0.1.0

The first version.

- A read-only sidebar of Claude Code sessions on this PC and on SSH machines: the ones in your SSH config, the ones
  you opened with Remote-SSH, and the ones you add by hand. A remote machine connects only once you click Connect, and
  stays connected across restarts until you disconnect it.
- Machine → project → session, with Watch and Unwatch per project. Each session shows its state (`waiting for you`,
  `running`, `no result`, `busy`, `idle`), what it is doing now and the last thing it said.
- A tab per session with your prompts, its replies and each tool call with its input, result and output, newest
  first; subagents' events appear in their parent's tab.
- A notification when a session starts waiting for you, and a status bar item counting the sessions that are busy,
  waiting for you or with no result.
- Starts with VS Code by default, or only when its sidebar is first opened (`agentLupe.startWith`).
- Reads only Claude Code's session logs and status files, never writes to them, and sends nothing anywhere: the
  only network traffic is the `ssh` connections to the machines you connect.
