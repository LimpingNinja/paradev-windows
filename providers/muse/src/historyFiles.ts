import type { Dirent } from "node:fs";
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export interface LogFile {
	path: string;
	mtimeMs: number;
}

/**
 * Recursively collects `.jsonl` files under `root` modified within
 * `maxAgeDays`. Directory symlinks are NOT followed: a cycle would
 * re-collect the same files many times over, and a benign symlink would
 * silently double-count usage.
 */
export async function collectLogFiles(
	root: string,
	maxAgeDays: number,
): Promise<LogFile[]> {
	const cutoffMs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
	const results: LogFile[] = [];

	async function walk(dir: string): Promise<void> {
		let entries: Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(path);
			} else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				try {
					const info = await stat(path);
					if (info.mtimeMs >= cutoffMs) {
						results.push({ path, mtimeMs: info.mtimeMs });
					}
				} catch {
					// Vanished mid-scan.
				}
			}
		}
	}

	await walk(root);
	return results;
}

const SESSION_LABEL_MAX = 80;

/** First real user prompt of a session, trimmed to one short line. */
export function toSessionLabel(text: unknown): string | null {
	if (typeof text !== "string") return null;
	const trimmed = text.trim();
	if (
		!trimmed ||
		trimmed.startsWith("<") ||
		trimmed.startsWith("#") ||
		trimmed.startsWith("Caveat:")
	) {
		return null;
	}
	const line = trimmed.split("\n", 1)[0] ?? "";
	if (!line) return null;
	return line.length > SESSION_LABEL_MAX
		? `${line.slice(0, SESSION_LABEL_MAX - 1)}…`
		: line;
}

/** Longest line handed to a parser; anything past this is a corrupt or foreign file. */
export const MAX_LINE_LENGTH = 32 * 1024 * 1024;

/** Calls `onLine` for every `\n`-terminated line of a UTF-8 file. A line longer than MAX_LINE_LENGTH is skipped. */
export async function forEachLine(
	path: string,
	onLine: (line: string) => void,
): Promise<void> {
	let pending = "";
	let skipping = false;
	const emit = (raw: string) => {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		if (line.length <= MAX_LINE_LENGTH) onLine(line);
	};
	try {
		const chunks = createReadStream(path, {
			encoding: "utf-8",
		}) as AsyncIterable<string>;
		for await (const chunk of chunks) {
			let start = 0;
			for (
				let end = chunk.indexOf("\n");
				end !== -1;
				end = chunk.indexOf("\n", start)
			) {
				if (skipping) {
					skipping = false;
				} else {
					const line = pending + chunk.slice(start, end);
					pending = "";
					emit(line);
				}
				start = end + 1;
			}
			if (skipping) continue;
			pending += chunk.slice(start);
			if (pending.length > MAX_LINE_LENGTH) {
				pending = "";
				skipping = true;
			}
		}
		if (!skipping && pending) emit(pending);
	} catch {
		// Unreadable or vanished mid-scan — skip the file.
	}
}

export function num(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: 0;
}
