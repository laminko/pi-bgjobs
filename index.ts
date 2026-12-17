/**
 * bgjobs — background jobs for pi.
 *
 * A job is a shell command that runs detached (own process group, nohup-like).
 * It survives the end of the pi session. Its output goes to a log file.
 * Each job belongs to the pi session that started it (session id). That session shows it, tails its log,
 * and gets its alerts. Other sessions see it only with /bg all, /bg list all, or bg_list {all: true}.
 * A new line that matches the job's alert regex becomes a message to the owner's agent.
 *
 * Registry: ~/.pi/agent/bgjobs/jobs.json. Logs: ~/.pi/agent/bgjobs/<name>.log.
 * Tools: bg_start, bg_list, bg_tail, bg_stop. Command: /bg [all|view <name>|list [all]|tail <name>|stop <name>].
 * UI: a line above the editor; click it, press ctrl+shift+b, or run /bg to open the job window.
 * Undo: stop the jobs (bg_stop), delete this folder and ~/.pi/agent/bgjobs/.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { MouseRegion, Text } from "@earendil-works/pi-tui";
import { createJobViewer, type ViewerAction, type ViewSource } from "./viewer.ts";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

// BGJOBS_DIR: a separate registry for tests, so a test never touches real jobs (a test once stopped a real job).
const DIR = process.env.BGJOBS_DIR || path.join(process.env.HOME ?? "/tmp", ".pi/agent/bgjobs");
const REG = path.join(DIR, "jobs.json");
const POLL_MS = 15_000;
const MAX_ALERT_LINES = 20;

interface Job {
	name: string;
	command: string;
	cwd: string;
	log: string;
	pid: number;
	started: string;
	alert?: string; // regex; matching new log lines are sent to the agent
	wake?: boolean; // true: an alert starts a turn when the agent is idle
	stopped?: string;
	session?: string; // id of the pi session that started the job; only that session gets its alerts
}

function load(): Record<string, Job> {
	try {
		return JSON.parse(fs.readFileSync(REG, "utf8"));
	} catch {
		return {};
	}
}
function save(r: Record<string, Job>) {
	fs.mkdirSync(DIR, { recursive: true });
	fs.writeFileSync(REG + ".tmp", JSON.stringify(r, null, 2));
	fs.renameSync(REG + ".tmp", REG);
}
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
function tail(file: string, n: number): string {
	try {
		const st = fs.statSync(file);
		const len = Math.min(st.size, 256 * 1024);
		const fd = fs.openSync(file, "r");
		const buf = Buffer.alloc(len);
		fs.readSync(fd, buf, 0, len, st.size - len);
		fs.closeSync(fd);
		return buf.toString("utf8").split("\n").filter(Boolean).slice(-n).join("\n");
	} catch (e: any) {
		return `(cannot read ${file}: ${e.message})`;
	}
}
function status(j: Job): "running" | "stopped" | "exited" {
	// poll() writes "exited, seen ..." for a job that ended by itself; bg_stop writes an ISO time.
	return alive(j.pid) ? "running" : j.stopped && !j.stopped.startsWith("exited") ? "stopped" : "exited";
}
function readTail(file: string, maxBytes: number): { text: string; size: number } {
	try {
		const size = fs.statSync(file).size;
		const len = Math.min(size, maxBytes);
		const fd = fs.openSync(file, "r");
		const buf = Buffer.alloc(len);
		fs.readSync(fd, buf, 0, len, size - len);
		fs.closeSync(fd);
		return { text: buf.toString("utf8"), size };
	} catch (e: any) {
		return { text: `(cannot read ${file}: ${e.message})`, size: -1 };
	}
}
function listText(keep: (j: Job) => boolean, total: number): string {
	const jobs = Object.values(load()).filter(keep);
	const head = `${jobs.length} of ${total} jobs.`;
	if (!jobs.length) return head;
	return head + "\n" + jobs
		.map(
			(j) =>
				`${j.name}  ${status(j)}  pid ${j.pid}  since ${j.started}\n  cmd: ${j.command}\n  log: ${j.log}${j.alert ? `\n  alert: /${j.alert}/` : ""}\n  session: ${j.session ?? "any (no owner)"}`,
		)
		.join("\n");
}
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

export default function bgjobs(pi: ExtensionAPI) {
	let timer: ReturnType<typeof setInterval> | undefined;
	const offsets = new Map<string, number>(); // log file -> bytes already read in this session
	let me: string | undefined; // this session's id, set at session_start
	// A job alerts only its own session. A job with no owner (started before this field) alerts every session.
	const mine = (j: Job) => !j.session || j.session === me;
	// Shown here: own jobs and jobs with no owner. `all` shows every session's jobs.
	const any = (_j: Job) => true;
	const total = () => Object.keys(load()).length;
	const source = (keep: (j: Job) => boolean): ViewSource => ({
		list: () => Object.values(load()).filter(keep),
		status: (j) => status(j as Job),
		readTail,
	});

	function startJob(name: string, command: string, cwd: string, alert?: string, wake = true, session = me): string {
		if (!/^[A-Za-z0-9_.-]+$/.test(name)) return `Bad name "${name}". Use letters, digits, _ . -`;
		if (alert) {
			try {
				new RegExp(alert);
			} catch (e: any) {
				return `Bad alert regex: ${e.message}`;
			}
		}
		const r = load();
		if (r[name] && alive(r[name].pid)) return `Job ${name} already runs (pid ${r[name].pid}). Stop it first.`;
		fs.mkdirSync(DIR, { recursive: true });
		const log = path.join(DIR, `${name}.log`);
		const fd = fs.openSync(log, "a");
		fs.writeSync(fd, `\n=== bgjobs start ${new Date().toISOString()} cwd=${cwd}\n=== ${command}\n`);
		const child = spawn("/bin/bash", ["-c", command], { cwd, detached: true, stdio: ["ignore", fd, fd] });
		child.unref();
		fs.closeSync(fd);
		if (!child.pid) return `Spawn failed for ${name}.`;
		r[name] = { name, command, cwd, log, pid: child.pid, started: new Date().toISOString(), alert, wake, session };
		save(r);
		offsets.set(log, fs.statSync(log).size);
		return `Started ${name}, pid ${child.pid}. Log: ${log}`;
	}

	function stopJob(name: string): string {
		const r = load();
		const j = r[name];
		if (!j) return `No job ${name}.`;
		if (alive(j.pid)) {
			try {
				process.kill(-j.pid, "SIGTERM"); // whole process group: bash + gcloud/ssh children
			} catch {
				try {
					process.kill(j.pid, "SIGTERM");
				} catch {}
			}
		}
		j.stopped = new Date().toISOString();
		save(r);
		return `Stopped ${name} (pid ${j.pid}).`;
	}

	// Job window (pattern of pi-multi-agent /workers): opened by a click on the widget line, ctrl+shift+b, or /bg.
	// Outside the TUI it falls back to the select picker below.
	let menuOpen = false;
	async function menu(ctx: ExtensionContext, initial?: string, all = false) {
		if (menuOpen || !ctx.hasUI) return;
		if (ctx.mode !== "tui") return picker(ctx, all);
		menuOpen = true;
		let current = initial;
		try {
			while (true) {
				const a = await ctx.ui.custom<ViewerAction>((tui, theme, keybindings, done) =>
					createJobViewer(source(all ? any : mine), current, tui, theme as any, keybindings as any, done),
				);
				if (!a || a.action === "close") return;
				current = a.name;
				const j = load()[a.name];
				if (!j) continue;
				if (a.action === "stop") {
					if (await ctx.ui.confirm(`Stop ${j.name}?`, `pid ${j.pid}\n${j.command}`)) ctx.ui.notify(stopJob(j.name), "info");
				} else if (a.action === "restart" || a.action === "start") {
					const verb = a.action === "restart" ? "Restart" : "Start again";
					if (!(await ctx.ui.confirm(`${verb} ${j.name}?`, `cwd ${j.cwd}\n${j.command}`))) continue;
					const up = alive(j.pid);
					const pre = up ? stopJob(j.name) + "\n" : "";
					if (up) await new Promise((res) => setTimeout(res, 1500));
					ctx.ui.notify(pre + startJob(j.name, j.command, j.cwd, j.alert, j.wake ?? true, j.session), "info");
				} else if (a.action === "remove") {
					if (!(await ctx.ui.confirm(`Remove ${j.name} from the list?`, `The log stays: ${j.log}`))) continue;
					const rr = load();
					delete rr[j.name];
					save(rr);
					current = undefined;
				}
			}
		} finally {
			menuOpen = false;
			(poll as any).last = undefined;
			poll(ctx);
		}
	}

	// Select-dialog picker: fallback for RPC mode (no custom components).
	async function picker(ctx: ExtensionContext, all = false) {
		if (menuOpen) return;
		menuOpen = true;
		try {
			const r = load();
			const jobs = Object.values(r).filter(all ? any : mine).sort((a, b) => Number(alive(b.pid)) - Number(alive(a.pid)) || b.started.localeCompare(a.started));
			if (!jobs.length) return ctx.ui.notify("0 jobs.", "info");
			const label = (j: Job) => `${j.name}  [${status(j)}]  pid ${j.pid}`;
			const pick = await ctx.ui.select("Background jobs", jobs.map(label));
			const j = jobs.find((x) => label(x) === pick);
			if (!j) return;
			const up = alive(j.pid);
			const acts = ["Tail (last 30 lines)", ...(up ? ["Stop", "Restart"] : ["Start again", "Remove from list"]), "Details"];
			const act = await ctx.ui.select(j.name, acts);
			if (!act) return;
			if (act.startsWith("Tail")) return ctx.ui.notify(`${j.name} (${status(j)}):\n${tail(j.log, 30)}`, "info");
			if (act === "Details")
				return ctx.ui.notify(
					`${j.name}  ${status(j)}  pid ${j.pid}\nstarted: ${j.started}${j.stopped ? `\nstopped: ${j.stopped}` : ""}\ncwd: ${j.cwd}\ncmd: ${j.command}\nlog: ${j.log}\nalert: ${j.alert ? `/${j.alert}/` : "none"}`,
					"info",
				);
			if (act === "Stop") {
				if (await ctx.ui.confirm(`Stop ${j.name}?`, `pid ${j.pid}\n${j.command}`)) ctx.ui.notify(stopJob(j.name), "info");
			} else if (act === "Restart" || act === "Start again") {
				if (!(await ctx.ui.confirm(`${act} ${j.name}?`, `cwd ${j.cwd}\n${j.command}`))) return;
				const a = up ? stopJob(j.name) + "\n" : "";
				if (up) await new Promise((res) => setTimeout(res, 1500));
				ctx.ui.notify(a + startJob(j.name, j.command, j.cwd, j.alert, j.wake ?? true, j.session), "info");
			} else if (act === "Remove from list") {
				const rr = load();
				delete rr[j.name];
				save(rr);
				ctx.ui.notify(`Removed ${j.name} from the list. Log kept: ${j.log}`, "info");
			}
		} finally {
			menuOpen = false;
			(poll as any).last = undefined; // redraw the widget at the next poll
			poll(ctx);
		}
	}

	function poll(ctx: ExtensionContext) {
		const r = load();
		const alerts: string[] = [];
		let running = 0;
		const names: string[] = [];
		for (const j of Object.values(r)) {
			// Another session's job: do not count it, do not read its log, do not alert, do not mark its exit.
			// The owner marks the exit, so the owner still gets the exit alert later.
			if (!mine(j)) continue;
			const up = alive(j.pid);
			if (up) {
				running++;
				names.push(j.name);
			}
			let size: number;
			try {
				size = fs.statSync(j.log).size;
			} catch {
				continue;
			}
			const prev = offsets.get(j.log);
			if (prev === undefined || size < prev) {
				offsets.set(j.log, size); // first sight in this session: start at the end
				continue;
			}
			if (size > prev && j.alert) {
				const fd = fs.openSync(j.log, "r");
				const len = Math.min(size - prev, 1024 * 1024);
				const buf = Buffer.alloc(len);
				fs.readSync(fd, buf, 0, len, size - len);
				fs.closeSync(fd);
				const re = new RegExp(j.alert);
				const hits = buf.toString("utf8").split("\n").filter((l) => l && re.test(l));
				if (hits.length) {
					alerts.push(`[${j.name}] ${hits.length} alert line(s):\n` + hits.slice(0, MAX_ALERT_LINES).join("\n"));
					if (j.wake) (poll as any).wake = true;
				}
			}
			offsets.set(j.log, size);
			if (!up && !j.stopped) {
				j.stopped = `exited, seen ${new Date().toISOString()}`;
				save(r);
				alerts.push(`[${j.name}] process ${j.pid} exited. Last lines:\n${tail(j.log, 5)}`);
			}
		}
		// One line above the editor. Set only on change, to avoid a re-render every poll.
		// Click on the line (fullscreen mode) or ctrl+shift+b opens the job picker.
		const line = running ? `bg: ${running} running: ${names.join(", ")}  (click or ctrl+shift+b)` : "";
		if (line !== (poll as any).last) {
			(poll as any).last = line;
			ctx.ui.setWidget(
				"bgjobs",
				line
					? (_tui: any, theme: any) =>
							new MouseRegion(new Text(theme.fg("dim", line), 0, 0), (ev) => {
								if (ev.type === "click" && ev.button === "left") {
									void menu(ctx);
									return { handled: true };
								}
								return undefined;
							})
					: undefined,
			);
		}
		if (alerts.length) {
			const wake = !!(poll as any).wake;
			(poll as any).wake = false;
			pi.sendMessage(
				{ customType: "bgjobs-alert", content: `Background job alert:\n${alerts.join("\n\n")}`, display: true, details: {} },
				{ deliverAs: "followUp", triggerTurn: wake },
			);
		}
	}

	pi.on("session_start", async (_e, ctx) => {
		if (timer) clearInterval(timer);
		me = ctx.sessionManager.getSessionId();
		for (const j of Object.values(load())) {
			try {
				offsets.set(j.log, fs.statSync(j.log).size);
			} catch {}
		}
		poll(ctx);
		timer = setInterval(() => {
			try {
				poll(ctx);
			} catch (e: any) {
				ctx.ui.notify(`bgjobs poll failed: ${e.message}`, "warning");
			}
		}, POLL_MS);
	});
	pi.on("session_shutdown", async () => {
		if (timer) clearInterval(timer);
		timer = undefined; // jobs keep running; only the tail stops
	});

	pi.registerTool({
		name: "bg_start",
		label: "Start background job",
		description:
			"Start a shell command as a detached background job. It keeps running after the pi session ends. Output goes to ~/.pi/agent/bgjobs/<name>.log. New log lines that match `alert` (a JS regex) are sent to the agent of this session only, while it is open.",
		promptSnippet: "Start a long-running shell command (monitor, watcher, loop) as a detached background job with log alerts",
		promptGuidelines: [
			"Use bg_start for monitors and loops that must run for hours, not bash with nohup or &.",
			"Give bg_start an `alert` regex that matches only the lines that need attention, so quiet lines do not wake the agent.",
		],
		parameters: Type.Object({
			name: Type.String({ description: "Unique job name: letters, digits, _ . -" }),
			command: Type.String({ description: "Shell command, run by /bin/bash -c" }),
			cwd: Type.Optional(Type.String({ description: "Working directory. Default: session cwd" })),
			alert: Type.Optional(Type.String({ description: "JS regex. Matching new log lines are sent to the agent" })),
			wake: Type.Optional(Type.Boolean({ description: "Alert starts a turn when the agent is idle. Default true" })),
		}),
		async execute(_id, p, _s, _u, ctx) {
			return text(startJob(p.name, p.command, p.cwd ?? ctx.cwd, p.alert, p.wake ?? true));
		},
	});
	pi.registerTool({
		name: "bg_list",
		label: "List background jobs",
		description:
			"List background jobs of this session (and jobs with no owner): name, state, pid, command, log, alert regex, owner session. all=true lists every session's jobs.",
		parameters: Type.Object({
			all: Type.Optional(Type.Boolean({ description: "List jobs of every session. Default false" })),
		}),
		async execute(_id, p) {
			return text(listText(p.all ? any : mine, total()));
		},
	});
	pi.registerTool({
		name: "bg_tail",
		label: "Tail background job log",
		description: "Show the last lines of a background job log.",
		parameters: Type.Object({
			name: Type.String(),
			lines: Type.Optional(Type.Number({ description: "Default 30, max 500" })),
		}),
		async execute(_id, p) {
			const j = load()[p.name];
			if (!j) return text(`No job ${p.name}.`);
			return text(`${j.name} (${status(j)}):\n${tail(j.log, Math.min(p.lines ?? 30, 500))}`);
		},
	});
	pi.registerTool({
		name: "bg_stop",
		label: "Stop background job",
		description: "Stop a background job (SIGTERM to its process group). The log and registry entry stay.",
		parameters: Type.Object({ name: Type.String() }),
		async execute(_id, p) {
			return text(stopJob(p.name));
		},
	});

	pi.registerShortcut("ctrl+shift+b", {
		description: "Background jobs: open the job picker",
		handler: async (ctx) => menu(ctx),
	});

	pi.registerCommand("bg", {
		description:
			"Background jobs of this session: /bg (window) | /bg all (every session) | /bg view <name> | /bg list [all] | /bg tail <name> | /bg stop <name>",
		handler: async (args, ctx) => {
			const [sub, name] = (args ?? "").trim().split(/\s+/);
			let out: string;
			if (!sub || sub === "menu") return menu(ctx);
			if (sub === "all") return menu(ctx, undefined, true);
			// An explicit name opens the job even if another session owns it.
			if (sub === "view" && name) return menu(ctx, name, !!load()[name] && !mine(load()[name]));
			if (sub === "list") out = listText(name === "all" ? any : mine, total());
			else if (sub === "tail" && name) out = tail(load()[name]?.log ?? "", 30);
			else if (sub === "stop" && name) out = stopJob(name);
			else out = "Usage: /bg (window) | /bg all | /bg view <name> | /bg list [all] | /bg tail <name> | /bg stop <name>";
			ctx.ui.notify(out, "info");
		},
	});
}
