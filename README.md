# pi-bgjobs

Let your [pi](https://github.com/earendil-works/pi) start long shell jobs that keep running after the session ends,
and wake the agent when a log line needs attention.

A job is a shell command that runs detached, in its own process group. Its output goes to a log file. While the
session that started the job is open, a new log line that matches the job's alert regex becomes a message to that
session's agent.

## Install

```bash
pi install git:github.com/laminko/pi-bgjobs
```

Or try it once without installing: `pi -e git:github.com/laminko/pi-bgjobs`. Or copy this folder to
`~/.pi/agent/extensions/bgjobs/` and run `/reload`.

## Use

Ask pi in plain language:

> Run `./load.sh 1 7` as a background job named `load`. Alert me on lines with `COMMIT:`, `STOP` or `EXIT rc=`.

pi starts the job and keeps talking with you. A matching line appears as a `Background job alert` message. When the
agent is idle, the message starts a turn (`wake: true`, the default).

## Watch

A line above the editor shows the running jobs of this session:

```
bg: 2 running: load, cdc-watch  (click or ctrl+shift+b)
```

Click it (fullscreen mode), press `ctrl+shift+b`, or type `/bg` to open the job window. The window has one tab per
job, a header (state, pid, cwd, command, log, alert) and the log body, which follows new lines.

## Sessions

The registry is shared by all pi sessions on the machine. Each job belongs to the session that started it.

| | Owner session | Other sessions |
|---|---|---|
| Widget line, `/bg`, `bg_list` | shows the job | does not show the job |
| Log alerts and the exit alert | gets them | gets none |
| `/bg all`, `/bg list all`, `bg_list {all: true}` | shows the job | shows the job |
| `/bg view <name>`, `/bg tail <name>`, `/bg stop <name>` | works | works, by exact name |

- The owner is the pi session id (`session` in the registry).
- When you resume the owner session (`pi -c`), its jobs and alerts come back. A fork or a new session has a new id, so
  it is not the owner.
- Restart from the job window keeps the owner.
- A job with no `session` field (started by version 0.1.0) belongs to every session.

## Alerts

- The owner session reads each job log every 15 s.
- The first read in a session starts at the end of the log. Old lines do not alert again.
- One alert message holds up to 20 matching lines per job.
- When a job exits by itself, the owner gets its last 5 lines.

## Reference

Tools for the agent:

| Tool | What it does |
|---|---|
| `bg_start` | Start a detached job. Args: `name`, `command`, `cwd` (default: session cwd), `alert` (JS regex), `wake` (default true). |
| `bg_list` | List this session's jobs: state, pid, command, log, alert, owner. `all: true` lists every job. |
| `bg_tail` | Last lines of a job log (default 30, max 500). |
| `bg_stop` | SIGTERM to the job's process group. The log and the registry entry stay. |

Commands:

| Command | What it does |
|---|---|
| `/bg` | Open the job window with this session's jobs. |
| `/bg all` | Open the job window with every job. |
| `/bg view <name>` | Open the job window on one job. |
| `/bg list [all]` | Print the jobs as text. |
| `/bg tail <name>` | Print the last 30 log lines. |
| `/bg stop <name>` | Stop a job. |

Keys in the job window: `←/→` tab, `↑/↓ PgUp/PgDn Home/End` and the mouse wheel scroll, `End` follows. `s` stop, `r`
restart or start again, `x` remove an ended job, `esc` close. Stop, restart and remove ask to confirm.

Files and settings:

| Item | Meaning |
|---|---|
| `~/.pi/agent/bgjobs/jobs.json` | Registry: `{name, command, cwd, log, pid, started, alert, wake, stopped, session}` per job. |
| `~/.pi/agent/bgjobs/<name>.log` | Job output. A start appends a `=== bgjobs start` header. |
| `BGJOBS_DIR` | Use another folder. Use it for tests, so a test never touches real jobs. |

## Known limits

- **Jobs do not survive a reboot.** Use launchd or systemd for that.
- **Alerts need the owner session open.** Lines written while it is closed do not alert later.
- **A session must reload to get a new version.** A session that runs an older version still shows and alerts on
  every job.
- **Log files are not rotated.**
- **The widget click works only in fullscreen mode.** The shortcut and `/bg` work in all modes.
- **Built and tested on macOS only.**

## License

[MIT](LICENSE)
