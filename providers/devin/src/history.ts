import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageLogEntry } from "./usageTypes";

/** One `message_nodes` row joined to its session, as Devin CLI stores it. */
export interface DevinMessageRow {
	session_id: string | null;
	chat_message: string | null;
	/** Unix seconds. */
	created_at: number | null;
	working_directory: string | null;
	model: string | null;
	title: string | null;
}

interface DevinChatMessage {
	message_id?: string;
	role?: string;
	metadata?: {
		request_id?: string;
		generation_model?: string;
		created_at?: string;
		metrics?: {
			input_tokens?: number;
			output_tokens?: number;
			cache_read_tokens?: number;
			cache_creation_tokens?: number | null;
		};
	};
}

function num(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Devin writes each assistant message twice (the streamed node and its
 * committed copy share `request_id`), and `metrics.input_tokens` is already
 * the non-cached share — cache reads sit in their own field.
 */
export function devinRowsToEntries(
	rows: Iterable<DevinMessageRow>,
	cutoffMs: number,
	out: UsageLogEntry[],
	sessionLabels?: Map<string, string>,
): void {
	const seen = new Set<string>();
	for (const row of rows) {
		if (!row.chat_message) continue;
		let message: DevinChatMessage;
		try {
			message = JSON.parse(row.chat_message);
		} catch {
			continue;
		}
		if (message.role !== "assistant") continue;
		const metrics = message.metadata?.metrics;
		if (!metrics) continue;
		const dedupeKey = message.metadata?.request_id ?? message.message_id;
		if (dedupeKey) {
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
		}
		const isoMs = Date.parse(message.metadata?.created_at ?? "");
		const timestampMs = Number.isFinite(isoMs)
			? isoMs
			: num(row.created_at) * 1000;
		if (!timestampMs || timestampMs < cutoffMs) continue;
		const uncachedInput = num(metrics.input_tokens);
		const cachedInput = num(metrics.cache_read_tokens);
		const cacheWrite = num(metrics.cache_creation_tokens);
		const output = num(metrics.output_tokens);
		if (uncachedInput + cachedInput + cacheWrite + output === 0) continue;
		const sessionId = row.session_id ?? "unknown";
		if (row.title && sessionLabels && !sessionLabels.has(sessionId)) {
			sessionLabels.set(sessionId, row.title);
		}
		out.push({
			agent: "devin",
			model: message.metadata?.generation_model || row.model || "unknown",
			timestampMs,
			cwd: row.working_directory ?? null,
			sessionId,
			uncachedInput,
			cachedInput,
			cacheWrite5m: cacheWrite,
			cacheWrite1h: 0,
			output,
			reasoningOutput: 0,
		});
	}
}

export function devinDbPath(
	env: NodeJS.ProcessEnv = process.env,
	platform: string = process.platform,
	home: string = homedir(),
): string {
	const dataHome =
		(platform === "win32" && env.APPDATA?.trim()) ||
		env.XDG_DATA_HOME?.trim() ||
		join(home, ".local", "share");
	return join(dataHome, "devin", "cli", "sessions.db");
}

const HISTORY_SQL = `SELECT m.session_id, m.created_at,
        json_object(
          'message_id', json_extract(m.chat_message, '$.message_id'),
          'role', 'assistant',
          'metadata', json_object(
            'request_id', json_extract(m.chat_message, '$.metadata.request_id'),
            'generation_model', json_extract(m.chat_message, '$.metadata.generation_model'),
            'created_at', json_extract(m.chat_message, '$.metadata.created_at'),
            'metrics', json(json_extract(m.chat_message, '$.metadata.metrics'))
          )
        ) AS chat_message,
        s.working_directory, s.model, s.title
 FROM message_nodes m
 LEFT JOIN sessions s ON s.id = m.session_id
 WHERE m.created_at >= ?
   AND CASE WHEN json_valid(m.chat_message)
         THEN json_extract(m.chat_message, '$.role') = 'assistant'
              AND json_type(m.chat_message, '$.metadata.metrics') = 'object'
       END`;

type SqliteDatabase = {
	prepare(sql: string): {
		iterate?(...params: unknown[]): Iterable<unknown>;
		all(...params: unknown[]): unknown[];
	};
	close(): void;
};

/**
 * Reads the CLI session database with Node's built-in SQLite, so the worker
 * needs no native binding tied to one runtime's ABI. Failures propagate so
 * the host can use its legacy reader.
 */
export async function devinHistory(options: {
	cutoffMs: number;
	env?: NodeJS.ProcessEnv;
	dbPath?: string;
	openDatabase?: (path: string) => SqliteDatabase;
}): Promise<(UsageLogEntry & { sessionLabel?: string })[]> {
	const dbPath = options.dbPath ?? devinDbPath(options.env ?? process.env);
	let db: SqliteDatabase | null = null;
	try {
		if (options.openDatabase) {
			db = options.openDatabase(dbPath);
		} else {
			const sqlite = await import("node:sqlite");
			db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
		}
		const statement = db.prepare(HISTORY_SQL);
		const cutoffSecs = Math.floor(options.cutoffMs / 1000);
		const rows = (statement.iterate?.(cutoffSecs) ??
			statement.all(cutoffSecs)) as Iterable<DevinMessageRow>;
		const entries: UsageLogEntry[] = [];
		const labels = new Map<string, string>();
		devinRowsToEntries(rows, options.cutoffMs, entries, labels);
		return entries.map((entry) => {
			const label = labels.get(entry.sessionId);
			return label ? { ...entry, sessionLabel: label } : entry;
		});
	} finally {
		try {
			db?.close();
		} catch {}
	}
}
