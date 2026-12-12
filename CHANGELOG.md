# Changelog

## 1.0.0

The first release on the Visual Studio Marketplace and Open VSX.

Agent Lupe shows every Claude Code session on this PC and on your SSH machines in one read-only sidebar, so you can
see which agent is busy, which is stuck and which is waiting for your approval without switching to each one.

- **Every machine in one sidebar:** this PC, the hosts in your SSH config, the ones you opened with Remote-SSH and
  the ones you add by hand. A remote machine connects only when you click Connect, using your own `ssh`, keys and
  config. Nothing is installed on it.
- **Each session at a glance:** its state (`waiting for you`, `running`, `no result`, `busy`, `idle`), what it is
  doing now and the last thing it said, grouped by machine and project. Sessions quiet for an hour drop off on their
  own (`agentLupe.activeWindowMinutes`).
- **A tab per session** with your prompts, its replies and each tool call with its input, result and output, newest
  first, subagents included.
- **A notification when an agent waits for you**, and a status bar item counting busy and waiting sessions.
- **Read-only and private:** it reads Claude Code's own logs and status files, never writes to them, makes no AI
  calls and sends nothing anywhere. The only network traffic is `ssh` to the machines you connect.
