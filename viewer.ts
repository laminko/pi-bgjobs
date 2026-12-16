/**
 * bgjobs viewer — full-screen window for background jobs, opened with ctx.ui.custom().
 * Pattern from pi-multi-agent extensions/multi-agent/ui.ts (createViewer): tabs, scroll, follow, clickable help.
 */
import * as fs from "node:fs";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

type ThemeLike = { fg(color: string, text: string): string; bold(text: string): string };
type KeybindingsLike = { matches(data: string, id: string): boolean };
type TuiLike = { requestRender(force?: boolean): void };
type MouseEventLike = { type: string; button: string; x: number; y: number; wheelDelta?: number };
type HitSpan<T> = { x0: number; x1: number; value: T };
const hit = <T>(spans: HitSpan<T>[], x: number): T | undefined => spans.find((s) => x >= s.x0 && x < s.x1)?.value;

export interface ViewJob {
	name: string;
	command: string;
	cwd: string;
	log: string;
	pid: number;
	started: string;
	stopped?: string;
	alert?: string;
}
export interface ViewSource {
	list(): ViewJob[]; // fresh read of the registry
	status(j: ViewJob): "running" | "stopped" | "exited";
	readTail(file: string, maxBytes: number): { text: string; size: number };
}
export type ViewerAction =
	| { action: "close" }
	| { action: "stop" | "restart" | "start" | "remove"; name: string };

const TAIL_BYTES = 256 * 1024;
const REFRESH_MS = 2000;
const STATE_COLOR = { running: "success", stopped: "dim", exited: "warning" } as const;
const STATE_ICON = { running: "●", stopped: "○", exited: "✗" } as const;

export function createJobViewer(
	src: ViewSource,
	initialName: string | undefined,
	tui: TuiLike,
	theme: ThemeLike,
	keybindings: KeybindingsLike,
	done: (r: ViewerAction) => void,
) {
	let current = initialName;
	let scroll = 0; // lines up from the bottom; 0 = follow
	let bodyHeight = 20;
	let closed = false;
	let tabSpans: HitSpan<string>[] = [];
	let helpSpans: HitSpan<string>[] = [];
	let lineCount = 0;
	let tabStart = 0;
	// Cache of wrapped log lines: key = file + size + width.
	let cacheKey = "";
	let cacheLines: string[] = [];
	let lastCount = -1; // wrapped lines of the current job at the last render

	// Redraw only when a log grows or a job changes state.
	let lastSig = "";
	const sig = () => src.list().map((j) => `${j.name}:${j.pid}:${src.status(j)}:${safeSize(j.log)}`).join("|");
	const timer = setInterval(() => {
		if (closed) return;
		const s = sig();
		if (s !== lastSig) {
			lastSig = s;
			tui.requestRender();
		}
	}, REFRESH_MS);

	const close = (r: ViewerAction) => {
		if (closed) return;
		closed = true;
		clearInterval(timer);
		done(r);
	};
	const jobs = () =>
		src.list().sort((a, b) => Number(src.status(b) === "running") - Number(src.status(a) === "running") || b.started.localeCompare(a.started));
	const pick = (list: ViewJob[]) => list.find((j) => j.name === current) ?? list[0];

	function logLines(j: ViewJob, width: number): string[] {
		const { text, size } = src.readTail(j.log, TAIL_BYTES);
		const key = `${j.log}:${size}:${width}`;
		if (key === cacheKey) return cacheLines;
		const raw = text.split("\n");
		if (raw.length && raw[raw.length - 1] === "") raw.pop();
		if (size > TAIL_BYTES) raw.shift(); // first line can be cut
		const out: string[] = [];
		for (const l of raw) {
			const styled = /^=== /.test(l)
				? theme.fg("dim", l)
				: / (HIT|ERROR|CORR) /.test(l)
					? theme.fg("error", l)
					: / WARN /.test(l)
						? theme.fg("warning", l)
						: / quiet/.test(l)
							? theme.fg("muted", l)
							: l;
			for (const w of wrapTextWithAnsi(styled, Math.max(10, width - 1))) out.push(" " + w);
		}
		cacheKey = key;
		cacheLines = out;
		return out;
	}

	return {
		render(width: number): string[] {
			const list = jobs();
			const j = pick(list);
			if (!j) return [theme.fg("muted", " No background jobs. (esc to close)")];
			if (j.name !== current) {
				current = j.name;
				scroll = 0;
				lastCount = -1;
			}
			const st = src.status(j);
			const rows = process.stdout.rows || 40;
			bodyHeight = Math.max(6, rows - 12);

			// Tab bar: a window of tabs that always holds the current one.
			const tabs = list.map((t) => {
				const s = src.status(t);
				const styled =
					t === j
						? theme.fg("accent", theme.bold(`[ ${STATE_ICON[s]} ${t.name} ]`))
						: theme.fg(STATE_COLOR[s], `  ${STATE_ICON[s]} ${t.name}  `);
				return { name: t.name, styled, w: visibleWidth(styled) };
			});
			const idx = list.indexOf(j);
			const counter = theme.fg("dim", ` job ${idx + 1}/${list.length}`);
			const room = width - 2 - visibleWidth(counter);
			const fits = (lo: number, hi: number) => {
				let t = 0;
				for (let i = lo; i <= hi; i++) t += tabs[i]!.w + 1;
				if (lo > 0) t += 5;
				if (hi < tabs.length - 1) t += 5;
				return t <= room;
			};
			tabStart = Math.max(0, Math.min(tabStart, idx));
			let tabEnd = tabStart;
			const grow = () => {
				tabEnd = tabStart;
				while (tabEnd + 1 < tabs.length && fits(tabStart, tabEnd + 1)) tabEnd++;
			};
			grow();
			while (tabEnd < idx) {
				tabStart++;
				grow();
			}
			tabSpans = [];
			let bar = " ";
			let x = 1;
			const place = (styled: string, value: string) => {
				const w = visibleWidth(styled);
				tabSpans.push({ x0: x, x1: x + w, value });
				bar += styled + " ";
				x += w + 1;
			};
			if (tabStart > 0) place(theme.fg("muted", `‹ ${tabStart}`), list[tabStart - 1]!.name);
			for (let i = tabStart; i <= tabEnd; i++) place(tabs[i]!.styled, tabs[i]!.name);
			if (tabEnd < tabs.length - 1) place(theme.fg("muted", `${tabs.length - 1 - tabEnd} ›`), list[tabEnd + 1]!.name);
			bar += counter;

			const header = [
				bar,
				` ${theme.fg(STATE_COLOR[st], st)}${theme.fg("muted", `  pid ${j.pid}  started ${j.started.replace("T", " ").slice(0, 19)}Z${j.stopped ? `  ended ${j.stopped}` : ""}`)}`,
				theme.fg("dim", ` cwd: ${j.cwd}`),
				theme.fg("dim", ` cmd: ${j.command}`),
				theme.fg("dim", ` log: ${j.log}   alert: ${j.alert ? `/${j.alert}/` : "none"}`),
			];

			const all = logLines(j, width);
			// New lines keep the view still when the user scrolled up.
			if (scroll && lastCount >= 0 && all.length > lastCount) scroll += all.length - lastCount;
			lastCount = all.length;
			scroll = Math.max(0, Math.min(scroll, Math.max(0, all.length - bodyHeight)));
			const end = all.length - scroll;
			const body = all.slice(Math.max(0, end - bodyHeight), end);
			while (body.length < bodyHeight) body.push("");

			const rule = theme.fg("dim", "─".repeat(Math.max(1, width)));
			helpSpans = [];
			let help = theme.fg("dim", " ←/→ tab · ↑/↓ PgUp/PgDn wheel · ");
			const acts: [string, string][] =
				st === "running"
					? [["End follow", "follow"], ["s stop", "stop"], ["r restart", "restart"], ["esc close", "close"]]
					: [["End follow", "follow"], ["r start again", "start"], ["x remove", "remove"], ["esc close", "close"]];
			acts.forEach(([t, v], i) => {
				const x0 = visibleWidth(help);
				help += theme.fg("muted", t);
				helpSpans.push({ x0, x1: x0 + t.length, value: v });
				if (i < acts.length - 1) help += theme.fg("dim", " · ");
			});
			help += theme.fg("dim", scroll ? `   ⏸ scrolled ${scroll}` : "   ▼ following");
			const out = [...header, rule, ...body, rule, help].map((l) => truncateToWidth(l, width));
			lineCount = out.length;
			lastSig = sig();
			return out;
		},

		handleMouse(e: MouseEventLike) {
			const j = pick(jobs());
			if (!j) return undefined;
			if (e.type === "wheel" && e.wheelDelta) {
				scroll = Math.max(0, scroll - e.wheelDelta);
				tui.requestRender();
				return { handled: true };
			}
			if (!(e.type === "click" && e.button === "left")) return undefined;
			if (e.y === 0) {
				const n = hit(tabSpans, e.x);
				if (n && n !== current) {
					current = n;
					scroll = 0;
					lastCount = -1;
					tui.requestRender();
				}
				return { handled: true };
			}
			if (e.y === lineCount - 1) {
				const a = hit(helpSpans, e.x);
				if (a === "follow") {
					scroll = 0;
					tui.requestRender();
				} else if (a === "close") close({ action: "close" });
				else if (a) close({ action: a as any, name: j.name });
				return { handled: true };
			}
			return undefined;
		},

		handleInput(data: string): void {
			const list = jobs();
			const j = pick(list);
			if (keybindings.matches(data, "tui.select.cancel") || data === "q") return close({ action: "close" });
			if (!j) return;
			const st = src.status(j);
			const i = list.indexOf(j);
			if (matchesKey(data, "right") || matchesKey(data, "tab")) {
				current = list[(i + 1) % list.length]!.name;
				scroll = 0;
				lastCount = -1;
			} else if (matchesKey(data, "left") || matchesKey(data, "shift+tab")) {
				current = list[(i - 1 + list.length) % list.length]!.name;
				scroll = 0;
				lastCount = -1;
			} else if (keybindings.matches(data, "tui.select.up")) scroll += 1;
			else if (keybindings.matches(data, "tui.select.down")) scroll = Math.max(0, scroll - 1);
			else if (keybindings.matches(data, "tui.select.pageUp")) scroll += Math.max(1, bodyHeight - 2);
			else if (keybindings.matches(data, "tui.select.pageDown")) scroll = Math.max(0, scroll - Math.max(1, bodyHeight - 2));
			else if (matchesKey(data, "end")) scroll = 0;
			else if (matchesKey(data, "home")) scroll = Number.MAX_SAFE_INTEGER / 2;
			else if (data === "s" && st === "running") return close({ action: "stop", name: j.name });
			else if (data === "r") return close({ action: st === "running" ? "restart" : "start", name: j.name });
			else if (data === "x" && st !== "running") return close({ action: "remove", name: j.name });
			else return;
			tui.requestRender();
		},

		invalidate(): void {
			cacheKey = "";
		},

		dispose(): void {
			closed = true;
			clearInterval(timer);
		},
	};
}

function safeSize(f: string): number {
	try {
		return fs.statSync(f).size;
	} catch {
		return -1;
	}
}
