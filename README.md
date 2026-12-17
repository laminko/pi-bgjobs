# pi-bgjobs

Detached background jobs for [pi](https://github.com/earendil-works/pi). A job is a shell command that keeps running after the pi session ends. While a session is open, new log lines that match the job's alert regex become messages to the agent.

## Install

```bash
pi install https://github.com/laminko/pi-bgjobs
```

Or copy this folder to `~/.pi/agent/extensions/bgjobs/` and run `/reload`.

## Tools for the agent

| Tool | What it does |
|---|---|
| `bg_start` | Start a command as a detached job (own process group). Args: `name`, `command`, `cwd`, `alert` (JS regex), `wake` (default true). |
| `bg_list` | List jobs: state, pid, command, log, alert regex. |
| `bg_tail` | Last lines of a job log (default 30, max 500). |
| `bg_stop` | SIGTERM to the job's process group. The log and the registry entry stay. |

## Alerts

- The extension reads each job log every 15 s while a session is open.
- A new line that matches `alert` is sent to the agent. With `wake: true`, it starts a turn when the agent is idle.
- When a job exits by itself, the agent gets its last 5 lines.
- The first read in a session starts at the end of each log. Old lines do not alert again.
- A job alerts only the session that started it (`session` = pi session id). Other sessions see the job, but get no alerts.
- When you resume the owner session, its alerts come back. A fork or a new session gets a new id, so it is not the owner.
- Restart from the job window keeps the owner.
- A job with no `session` field (started by an older version) alerts every session.

## UI

- A line above the editor: `bg: N running: <names>`.
- Click it (fullscreen mode), press `ctrl+shift+b`, or run `/bg` to open the job window.
- Window: one tab per job, a header (state, pid, cwd, command, log, alert), and the log body. The body follows new lines.
- Keys: `←/→` tab, `↑/↓ PgUp/PgDn Home/End` and the mouse wheel scroll, `End` follows. `s` stop, `r` restart or start again, `x` remove an ended job, `esc` close. Stop, restart and remove ask to confirm.
- Commands: `/bg view <name>`, `/bg list`, `/bg tail <name>`, `/bg stop <name>`.

## Files

- Registry: `~/.pi/agent/bgjobs/jobs.json`. Logs: `~/.pi/agent/bgjobs/<name>.log`.
- `BGJOBS_DIR` overrides the folder. Use it for tests, so a test never touches real jobs.

## Limits

- The registry is shared by all pi sessions. Every session shows every job. Only the owner session gets its alerts.
- Jobs do not survive a reboot. Use launchd or systemd for that.
- Log files are not rotated.
- The click on the widget works only in fullscreen mode. The shortcut and `/bg` work in all modes.

## License

MIT
