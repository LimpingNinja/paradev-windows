import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveAppHomeDir } from "../paths";
import { fail } from "./errors";

export function resolveHome(home?: string): string {
	return home ? path.resolve(home) : resolveAppHomeDir();
}

export function providersDir(home?: string): string {
	return path.join(resolveHome(home), "providers");
}

export function packagesDir(home?: string): string {
	return path.join(providersDir(home), "packages");
}

export function leasesDir(home?: string): string {
	return path.join(providersDir(home), "leases");
}

export function trustRootsFile(home?: string): string {
	return path.join(providersDir(home), "trust", "roots.json");
}

export function storeFile(home?: string): string {
	return path.join(providersDir(home), "store.json");
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function packageSegment(id: string): string {
	return WINDOWS_RESERVED.test(id) ? `_${id}` : id;
}

export function packageDir(id: string, digest: string, home?: string): string {
	const hex = digest.startsWith("sha256:") ? digest.slice(7) : digest;
	return path.join(packagesDir(home), packageSegment(id), hex);
}

export interface ProviderVersionRecord {
	digest: string;
	version: string;
	publisher: string;
	harness: string;
	source: "local" | "signed" | "catalog";
	keyId?: string;
	stagedAt: string;
	lastActivatedAt?: string;
}

export interface ProviderRecord {
	id: string;
	activeDigest?: string;
	previousDigest?: string;
	enabled: boolean;
	versions: Record<string, ProviderVersionRecord>;
	updatedAt: string;
}

export interface RetainedVersion {
	id: string;
	digest: string;
	removedAt: string;
}

export interface ProviderLedger {
	version: 1;
	providers: Record<string, ProviderRecord>;
	retained: RetainedVersion[];
}

export function emptyLedger(): ProviderLedger {
	return { version: 1, providers: {}, retained: [] };
}

export function atomicWriteFile(file: string, data: Buffer | string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	try {
		fs.writeFileSync(tmp, data);
		fs.renameSync(tmp, file);
	} catch (error) {
		fs.rmSync(tmp, { force: true });
		throw error;
	}
}

export function atomicWriteJson(file: string, value: unknown): void {
	atomicWriteFile(file, `${JSON.stringify(value, null, "\t")}\n`);
}

function backupFile(file: string): string {
	return `${file}.bak`;
}

function parseLedger(raw: string): ProviderLedger | null {
	try {
		const parsed = JSON.parse(raw) as Partial<ProviderLedger> | null;
		if (
			!parsed ||
			parsed.version !== 1 ||
			typeof parsed.providers !== "object" ||
			parsed.providers === null ||
			Array.isArray(parsed.providers)
		) {
			return null;
		}
		return {
			version: 1,
			providers: parsed.providers as ProviderLedger["providers"],
			retained: Array.isArray(parsed.retained) ? parsed.retained : [],
		};
	} catch {
		return null;
	}
}

export function readLedger(home?: string): ProviderLedger | null {
	const file = storeFile(home);
	for (const candidate of [file, backupFile(file)]) {
		try {
			const parsed = parseLedger(fs.readFileSync(candidate, "utf8"));
			if (parsed) return parsed;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") continue;
			if (candidate === file && !fs.existsSync(backupFile(file))) {
				return emptyLedger();
			}
		}
	}
	if (!fs.existsSync(file) && !fs.existsSync(backupFile(file))) {
		return emptyLedger();
	}
	return null;
}

export function readLedgerForWrite(home?: string): ProviderLedger {
	const ledger = readLedger(home);
	if (!ledger) {
		throw fail(
			"corrupt-store",
			`${storeFile(home)} cannot be read, so it was left unchanged. Fix or move it, then try again.`,
		);
	}
	return ledger;
}

export function writeLedger(ledger: ProviderLedger, home?: string): void {
	const file = storeFile(home);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	if (fs.existsSync(file)) {
		atomicWriteFile(backupFile(file), fs.readFileSync(file));
	}
	atomicWriteJson(file, ledger);
}

const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 60_000;
const inProcess = new Map<string, Promise<unknown>>();

function sleepSync(ms: number): void {
	try {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
	} catch {
		const until = Date.now() + ms;
		while (Date.now() < until) {
			// Fall back to a short spin when Atomics.wait is unavailable.
		}
	}
}

export function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function acquireLockDir(home?: string): { dir: string; token: string } {
	const dir = path.join(providersDir(home), ".lock");
	fs.mkdirSync(providersDir(home), { recursive: true });
	const token = randomUUID();
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			fs.mkdirSync(dir);
			fs.writeFileSync(
				path.join(dir, "owner.json"),
				JSON.stringify({ pid: process.pid, token, at: Date.now() }),
			);
			return { dir, token };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		let stale = false;
		try {
			const owner = JSON.parse(
				fs.readFileSync(path.join(dir, "owner.json"), "utf8"),
			) as { pid?: number; at?: number };
			stale =
				typeof owner.at === "number" &&
				Date.now() - owner.at > LOCK_STALE_MS &&
				(typeof owner.pid !== "number" || !pidAlive(owner.pid));
		} catch {
			try {
				stale = Date.now() - fs.statSync(dir).mtimeMs > LOCK_STALE_MS;
			} catch {
				stale = false;
			}
		}
		if (stale) {
			fs.rmSync(dir, { recursive: true, force: true });
			continue;
		}
		if (Date.now() >= deadline) {
			throw fail(
				"locked",
				"Another provider change is in progress on this machine, so this change was not made. Try again.",
			);
		}
		sleepSync(10);
	}
}

function releaseLockDir(lock: { dir: string; token: string }): void {
	try {
		const owner = JSON.parse(
			fs.readFileSync(path.join(lock.dir, "owner.json"), "utf8"),
		) as { token?: string };
		if (owner.token !== lock.token) return;
	} catch {
		return;
	}
	fs.rmSync(lock.dir, { recursive: true, force: true });
}

export async function withStoreLock<T>(
	home: string | undefined,
	change: () => Promise<T> | T,
): Promise<T> {
	const key = providersDir(home);
	const previous = inProcess.get(key) ?? Promise.resolve();
	const run = previous.then(async () => {
		const lock = acquireLockDir(home);
		try {
			return await change();
		} finally {
			releaseLockDir(lock);
		}
	});
	inProcess.set(
		key,
		run.catch(() => undefined),
	);
	return run;
}
