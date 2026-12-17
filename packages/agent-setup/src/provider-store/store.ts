import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProviderManifest } from "@superset/shared/chat-providers";
import { fail } from "./errors";
import {
	leasesDir,
	type ProviderLedger,
	type ProviderRecord,
	type ProviderVersionRecord,
	packageDir,
	packagesDir,
	pidAlive,
	providersDir,
	readLedger,
	readLedgerForWrite,
	withStoreLock,
	writeLedger,
} from "./ledger";
import {
	collectDirectory,
	parsePack,
	type VerifiedPackage,
	verifyFileSet,
} from "./package";
import {
	parseSignatureFile,
	readTrustRoots,
	type TrustRoots,
	tryReadTrustRoots,
	verifySignature,
} from "./trust";

export interface InstalledProvider {
	manifest: ProviderManifest;
	directory: string;
	digest: string;
	enabled: boolean;
}

export interface ProviderVersionInfo {
	manifest: ProviderManifest;
	directory: string;
	digest: string;
	enabled: boolean;
	state: "active" | "previous" | "staged";
	source: ProviderVersionRecord["source"];
	keyId?: string;
	stagedAt: string;
	lastActivatedAt?: string;
	leased: boolean;
}

export type ProviderManageAction =
	| "install"
	| "update"
	| "disable"
	| "enable"
	| "rollback"
	| "remove";

export interface ProviderManageInput {
	id: string;
	action: ProviderManageAction;
	digest: string;
	// Active digest the caller saw when consent was granted; null means the
	// caller saw no active version. Omitted means no expectation was recorded.
	expectedActiveDigest?: string | null;
}

export interface StageOptions {
	home?: string;
	trustLocal?: boolean;
	source?: "local" | "signed" | "catalog";
}

export interface ProviderTrust {
	source: "local" | "signed" | "catalog";
	keyId?: string;
}

export function resolvePackageTrust(
	pkg: VerifiedPackage,
	options: { home?: string; trustLocal?: boolean; source?: "catalog" },
	roots?: TrustRoots,
): ProviderTrust {
	const resolvedRoots = roots ?? readTrustRoots(options.home);
	if (resolvedRoots.revokedDigests.includes(pkg.digest)) {
		throw fail(
			"revoked",
			`Provider ${pkg.manifest.id}@${pkg.manifest.version} (${pkg.digest}) is revoked on this machine.`,
		);
	}
	const signature = parseSignatureFile(pkg.files);
	if (signature) {
		const key = verifySignature(
			signature,
			pkg.manifest,
			pkg.digest,
			resolvedRoots,
		);
		return {
			source: options.source === "catalog" ? "catalog" : "signed",
			keyId: key.keyId,
		};
	}
	if (options.trustLocal === true && options.source !== "catalog") {
		return { source: "local" };
	}
	throw fail(
		"untrusted",
		`Provider ${pkg.manifest.id}@${pkg.manifest.version} is not signed. Stage it from this machine with explicit local approval (providers stage --trust-local), or sign it and add the publisher key first.`,
	);
}

function assertHeldSignature(
	held: VerifiedPackage,
	pkg: VerifiedPackage,
): void {
	const heldSig = parseSignatureFile(held.files);
	const nextSig = parseSignatureFile(pkg.files);
	const same =
		(!heldSig && !nextSig) ||
		(heldSig !== null &&
			nextSig !== null &&
			heldSig.publisher === nextSig.publisher &&
			heldSig.keyId === nextSig.keyId &&
			heldSig.digest === nextSig.digest &&
			heldSig.signature === nextSig.signature);
	if (same) return;
	throw fail(
		"conflict",
		`Provider "${pkg.manifest.id}" ${pkg.digest} is already staged with ${heldSig ? "a different signature" : "no signature"}, and staged files cannot be changed in place, so nothing was changed. Remove that version first (paradev providers remove ${pkg.manifest.id} --digest ${pkg.digest}), then stage it again.`,
	);
}

function checkHeldPackage(pkg: VerifiedPackage, target: string): void {
	const held = verifyFileSet(collectDirectory(target));
	if (held.digest !== pkg.digest || held.manifest.id !== pkg.manifest.id) {
		throw fail(
			"digest-mismatch",
			`Installed files at ${target} do not match ${pkg.digest}, so they were left in place.`,
		);
	}
	assertHeldSignature(held, pkg);
}

function writeImmutablePackage(pkg: VerifiedPackage, home?: string): string {
	const target = packageDir(pkg.manifest.id, pkg.digest, home);
	if (fs.existsSync(target)) {
		checkHeldPackage(pkg, target);
		return target;
	}
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const staging = `${target}.incoming-${process.pid}-${randomUUID()}`;
	try {
		for (const [entry, data] of pkg.files) {
			const destination = path.resolve(staging, entry);
			if (!destination.startsWith(`${path.resolve(staging)}${path.sep}`)) {
				throw fail(
					"invalid-package",
					`Package path "${entry}" escapes its staging folder.`,
				);
			}
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			fs.writeFileSync(destination, data, { mode: 0o644 });
		}
		const staged = verifyFileSet(collectDirectory(staging));
		if (staged.digest !== pkg.digest) {
			throw fail(
				"digest-mismatch",
				"Staged files changed while they were copied, so nothing was installed.",
			);
		}
		fs.renameSync(staging, target);
	} catch (error) {
		fs.rmSync(staging, { recursive: true, force: true });
		if (fs.existsSync(target)) {
			checkHeldPackage(pkg, target);
			return target;
		}
		throw error;
	}
	return target;
}

function assertNoHarnessConflict(
	ledger: ProviderLedger,
	manifest: ProviderManifest,
): void {
	for (const record of Object.values(ledger.providers)) {
		if (record.id === manifest.id || !record.activeDigest) continue;
		const active = record.versions[record.activeDigest];
		if (active && active.harness === manifest.harness) {
			throw fail(
				"harness-conflict",
				`Harness "${manifest.harness}" is already provided by installed provider "${record.id}". Remove it before installing "${manifest.id}".`,
			);
		}
	}
}

export async function stageVerifiedPackage(
	pkg: VerifiedPackage,
	options: StageOptions,
	trust?: ProviderTrust,
): Promise<InstalledProvider> {
	const resolvedTrust =
		trust ??
		resolvePackageTrust(pkg, {
			home: options.home,
			trustLocal: options.trustLocal,
			source: options.source === "catalog" ? "catalog" : undefined,
		});
	return withStoreLock(options.home, () => {
		const ledger = readLedgerForWrite(options.home);
		const directory = writeImmutablePackage(pkg, options.home);
		const now = new Date().toISOString();
		let record = ledger.providers[pkg.manifest.id];
		if (!record) {
			record = {
				id: pkg.manifest.id,
				enabled: true,
				versions: {},
				updatedAt: now,
			};
			ledger.providers[pkg.manifest.id] = record;
		}
		const held = record.versions[pkg.digest];
		record.versions[pkg.digest] = {
			digest: pkg.digest,
			version: pkg.manifest.version,
			publisher: pkg.manifest.publisher,
			harness: pkg.manifest.harness,
			source: resolvedTrust.source,
			...(resolvedTrust.keyId ? { keyId: resolvedTrust.keyId } : {}),
			stagedAt: held?.stagedAt ?? now,
			...(held?.lastActivatedAt
				? { lastActivatedAt: held.lastActivatedAt }
				: {}),
		};
		record.updatedAt = now;
		ledger.retained = ledger.retained.filter(
			(entry) => !(entry.id === pkg.manifest.id && entry.digest === pkg.digest),
		);
		writeLedger(ledger, options.home);
		return {
			manifest: pkg.manifest,
			directory,
			digest: pkg.digest,
			enabled: record.activeDigest === pkg.digest ? record.enabled : false,
		};
	});
}

export async function stageProvider(
	directory: string,
	options: { home?: string; trustLocal?: boolean } = {},
): Promise<InstalledProvider> {
	const pkg = verifyFileSet(collectDirectory(directory));
	return stageVerifiedPackage(pkg, options);
}

export async function stageProviderPack(
	pack: string | Buffer,
	options: { home?: string; trustLocal?: boolean } = {},
): Promise<InstalledProvider> {
	const bytes = typeof pack === "string" ? fs.readFileSync(pack) : pack;
	const pkg = parsePack(bytes);
	return stageVerifiedPackage(pkg, options);
}

function verifyInstalledOrThrow(
	record: ProviderRecord,
	version: ProviderVersionRecord,
	roots: TrustRoots | null,
	home?: string,
): InstalledProvider {
	if (!roots) {
		throw fail(
			"corrupt-store",
			"Trust roots cannot be read, so no staged provider can be verified.",
		);
	}
	if (roots.revokedDigests.includes(version.digest)) {
		throw fail(
			"revoked",
			`Provider "${record.id}" ${version.digest} is revoked.`,
		);
	}
	if (version.keyId && roots.revokedKeyIds.includes(version.keyId)) {
		throw fail(
			"revoked",
			`The signing key for "${record.id}" ${version.digest} is revoked.`,
		);
	}
	const directory = packageDir(record.id, version.digest, home);
	const pkg = verifyFileSet(collectDirectory(directory));
	if (
		pkg.digest !== version.digest ||
		pkg.manifest.id !== record.id ||
		pkg.manifest.version !== version.version ||
		pkg.manifest.publisher !== version.publisher ||
		pkg.manifest.harness !== version.harness
	) {
		throw fail(
			"digest-mismatch",
			`Staged provider "${record.id}" ${version.digest} does not match its files on this machine.`,
		);
	}
	const signature = parseSignatureFile(pkg.files);
	if (version.source === "local") {
		if (signature) verifySignature(signature, pkg.manifest, pkg.digest, roots);
	} else {
		if (!signature) {
			throw fail(
				"signature-invalid",
				`Staged provider "${record.id}" ${version.digest} has no signature, but it was staged as signed.`,
			);
		}
		const key = verifySignature(signature, pkg.manifest, pkg.digest, roots);
		if (version.keyId && key.keyId !== version.keyId) {
			throw fail(
				"signature-invalid",
				`Staged provider "${record.id}" ${version.digest} was signed by a different key than the one recorded.`,
			);
		}
	}
	return {
		manifest: pkg.manifest,
		directory,
		digest: pkg.digest,
		enabled: record.activeDigest === version.digest ? record.enabled : false,
	};
}

function verifiedInstalled(
	record: ProviderRecord,
	version: ProviderVersionRecord,
	roots: TrustRoots | null,
	home?: string,
): InstalledProvider | null {
	try {
		return verifyInstalledOrThrow(record, version, roots, home);
	} catch {
		return null;
	}
}

export function readProviderStore(home?: string): InstalledProvider[] {
	const ledger = readLedger(home);
	if (!ledger) return [];
	const roots = tryReadTrustRoots(home);
	const installed: InstalledProvider[] = [];
	const harnesses = new Set<string>();
	for (const record of Object.values(ledger.providers).sort((a, b) =>
		a.id.localeCompare(b.id),
	)) {
		if (!record.activeDigest) continue;
		const version = record.versions[record.activeDigest];
		if (!version) continue;
		const provider = verifiedInstalled(record, version, roots, home);
		if (!provider || harnesses.has(provider.manifest.harness)) continue;
		harnesses.add(provider.manifest.harness);
		installed.push(provider);
	}
	return installed;
}

export function listProviderCatalog(home?: string): InstalledProvider[] {
	const ledger = readLedger(home);
	if (!ledger) return [];
	const roots = tryReadTrustRoots(home);
	const catalog: InstalledProvider[] = [];
	for (const record of Object.values(ledger.providers).sort((a, b) =>
		a.id.localeCompare(b.id),
	)) {
		for (const version of Object.values(record.versions)) {
			if (version.digest === record.activeDigest) continue;
			const provider = verifiedInstalled(record, version, roots, home);
			if (provider) catalog.push({ ...provider, enabled: false });
		}
	}
	return catalog.sort(
		(a, b) =>
			a.manifest.id.localeCompare(b.manifest.id) ||
			a.manifest.version.localeCompare(b.manifest.version),
	);
}

export interface ProviderLease {
	leaseId: string;
	id: string;
	digest: string;
	createdAt: string;
	pid: number;
}

export function listProviderLeases(home?: string): ProviderLease[] {
	const dir = leasesDir(home);
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch {
		return [];
	}
	const leases: ProviderLease[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const file = path.join(dir, name);
		try {
			const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ProviderLease;
			if (!parsed?.leaseId || !parsed?.id || !parsed?.digest) continue;
			if (
				!Number.isInteger(parsed.pid) ||
				parsed.pid <= 0 ||
				!pidAlive(parsed.pid)
			) {
				fs.rmSync(file, { force: true });
				continue;
			}
			leases.push(parsed);
		} catch {
			// A torn lease file holds nothing, so it does not retain a version.
		}
	}
	return leases;
}

export function acquireProviderLease(
	id: string,
	digest: string,
	home?: string,
): ProviderLease {
	const directory = packageDir(id, digest, home);
	if (!fs.existsSync(directory)) {
		throw fail(
			"not-found",
			`Provider ${id} ${digest} is not on this machine, so it cannot be leased.`,
		);
	}
	const lease: ProviderLease = {
		leaseId: randomUUID(),
		id,
		digest,
		createdAt: new Date().toISOString(),
		pid: process.pid,
	};
	fs.mkdirSync(leasesDir(home), { recursive: true });
	fs.writeFileSync(
		path.join(leasesDir(home), `${lease.leaseId}.json`),
		`${JSON.stringify(lease, null, "\t")}\n`,
		{ flag: "wx" },
	);
	return lease;
}

export function releaseProviderLease(leaseId: string, home?: string): void {
	if (!/^[a-zA-Z0-9-]+$/.test(leaseId)) {
		throw fail("not-found", `"${leaseId}" is not a lease id.`);
	}
	fs.rmSync(path.join(leasesDir(home), `${leaseId}.json`), { force: true });
}

function leasedKeys(home?: string): Set<string> {
	return new Set(
		listProviderLeases(home).map((lease) => `${lease.id}\0${lease.digest}`),
	);
}

export function listProviderVersions(home?: string): ProviderVersionInfo[] {
	const ledger = readLedger(home);
	if (!ledger) return [];
	const roots = tryReadTrustRoots(home);
	const leased = leasedKeys(home);
	const versions: ProviderVersionInfo[] = [];
	for (const record of Object.values(ledger.providers)) {
		for (const version of Object.values(record.versions)) {
			const provider = verifiedInstalled(record, version, roots, home);
			if (!provider) continue;
			versions.push({
				...provider,
				state:
					version.digest === record.activeDigest
						? "active"
						: version.digest === record.previousDigest
							? "previous"
							: "staged",
				source: version.source,
				...(version.keyId ? { keyId: version.keyId } : {}),
				stagedAt: version.stagedAt,
				...(version.lastActivatedAt
					? { lastActivatedAt: version.lastActivatedAt }
					: {}),
				leased: leased.has(`${record.id}\0${version.digest}`),
			});
		}
	}
	return versions.sort(
		(a, b) =>
			a.manifest.id.localeCompare(b.manifest.id) ||
			a.state.localeCompare(b.state) ||
			a.manifest.version.localeCompare(b.manifest.version),
	);
}

function collectGarbageLocked(ledger: ProviderLedger, home?: string): string[] {
	const leased = leasedKeys(home);
	const referenced = new Set<string>();
	for (const record of Object.values(ledger.providers)) {
		for (const digest of Object.keys(record.versions)) {
			referenced.add(packageDir(record.id, digest, home));
		}
	}
	for (const lease of listProviderLeases(home)) {
		referenced.add(packageDir(lease.id, lease.digest, home));
	}
	const removed: string[] = [];
	ledger.retained = ledger.retained.filter((entry) => {
		if (leased.has(`${entry.id}\0${entry.digest}`)) return true;
		const dir = packageDir(entry.id, entry.digest, home);
		fs.rmSync(dir, { recursive: true, force: true });
		removed.push(dir);
		return false;
	});
	const root = packagesDir(home);
	if (fs.existsSync(root)) {
		for (const segment of fs.readdirSync(root)) {
			const segmentDir = path.join(root, segment);
			if (!fs.lstatSync(segmentDir).isDirectory()) continue;
			for (const hex of fs.readdirSync(segmentDir)) {
				const dir = path.join(segmentDir, hex);
				if (
					hex.includes(".incoming-") &&
					Date.now() - fs.lstatSync(dir).mtimeMs < 60 * 60_000
				) {
					continue;
				}
				if (referenced.has(dir)) continue;
				if (
					ledger.retained.some(
						(entry) => packageDir(entry.id, entry.digest, home) === dir,
					)
				) {
					continue;
				}
				fs.rmSync(dir, { recursive: true, force: true });
				removed.push(dir);
			}
			if (fs.readdirSync(segmentDir).length === 0) {
				fs.rmSync(segmentDir, { recursive: true, force: true });
			}
		}
	}
	return removed;
}

export async function collectProviderGarbage(
	home?: string,
): Promise<{ removed: string[] }> {
	return withStoreLock(home, () => {
		const ledger = readLedgerForWrite(home);
		const removed = collectGarbageLocked(ledger, home);
		writeLedger(ledger, home);
		return { removed };
	});
}

function requireRecord(ledger: ProviderLedger, id: string): ProviderRecord {
	const record = ledger.providers[id];
	if (!record) {
		throw fail("not-found", `Provider "${id}" is not staged on this machine.`);
	}
	return record;
}

function requireStaged(
	record: ProviderRecord,
	digest: string,
	roots: TrustRoots,
	home?: string,
): { version: ProviderVersionRecord; provider: InstalledProvider } {
	const version = record.versions[digest];
	if (!version) {
		throw fail(
			"not-staged",
			`Provider "${record.id}" ${digest} is not staged on this machine. Stage it first, then install it.`,
		);
	}
	if (roots.revokedDigests.includes(digest)) {
		throw fail("revoked", `Provider "${record.id}" ${digest} is revoked.`);
	}
	const provider = verifyInstalledOrThrow(record, version, roots, home);
	return { version, provider };
}

function activate(
	ledger: ProviderLedger,
	record: ProviderRecord,
	digest: string,
	roots: TrustRoots,
	home?: string,
): void {
	const { provider } = requireStaged(record, digest, roots, home);
	assertNoHarnessConflict(ledger, provider.manifest);
	const now = new Date().toISOString();
	if (record.activeDigest && record.activeDigest !== digest) {
		record.previousDigest = record.activeDigest;
	}
	record.activeDigest = digest;
	record.enabled = true;
	record.updatedAt = now;
	const version = record.versions[digest];
	if (version) version.lastActivatedAt = now;
}

function assertExpectedActive(
	record: ProviderRecord,
	expected: string | null | undefined,
	action: string,
): void {
	if (expected === undefined) return;
	const active = record.activeDigest ?? null;
	if (expected === active) return;
	throw fail(
		"conflict",
		`Provider "${record.id}" now runs ${active ?? "no active version"}, not ${expected ?? "no active version"} as shown when this ${action} was approved, so it was not applied. Refresh and try again.`,
	);
}

function requireActiveDigest(
	record: ProviderRecord,
	digest: string,
	action: string,
): string {
	if (!record.activeDigest) {
		throw fail(
			"not-found",
			`Provider "${record.id}" is not installed, so it cannot be ${action}.`,
		);
	}
	if (digest && digest !== record.activeDigest) {
		throw fail(
			"conflict",
			`Provider "${record.id}" now runs ${record.activeDigest}, not ${digest}, so this ${action} was not applied. Refresh and try again.`,
		);
	}
	return record.activeDigest;
}

export async function manageProvider(
	input: ProviderManageInput,
	home?: string,
): Promise<void> {
	await withStoreLock(home, () => {
		const ledger = readLedgerForWrite(home);
		const roots = readTrustRoots(home);
		if (!ledger.providers[input.id] && input.action === "remove") {
			collectGarbageLocked(ledger, home);
			writeLedger(ledger, home);
			return;
		}
		const record = requireRecord(ledger, input.id);
		const now = new Date().toISOString();
		switch (input.action) {
			case "install":
			case "update": {
				if (!input.digest) {
					throw fail(
						"not-staged",
						`Installing "${input.id}" needs the digest of a staged version.`,
					);
				}
				if (record.activeDigest === input.digest) {
					requireStaged(record, input.digest, roots, home);
					record.enabled = true;
					record.updatedAt = now;
					break;
				}
				assertExpectedActive(record, input.expectedActiveDigest, input.action);
				activate(ledger, record, input.digest, roots, home);
				break;
			}
			case "rollback": {
				const active = requireActiveDigest(record, "", "rolled back");
				if (input.digest && input.digest === active) {
					requireStaged(record, active, roots, home);
					record.enabled = true;
					record.updatedAt = now;
					break;
				}
				assertExpectedActive(record, input.expectedActiveDigest, "rollback");
				const target = input.digest ? input.digest : record.previousDigest;
				if (!target) {
					throw fail(
						"not-staged",
						`Provider "${input.id}" has no previous version to roll back to.`,
					);
				}
				activate(ledger, record, target, roots, home);
				break;
			}
			case "disable": {
				assertExpectedActive(record, input.expectedActiveDigest, "disable");
				requireActiveDigest(record, input.digest, "disabled");
				record.enabled = false;
				record.updatedAt = now;
				break;
			}
			case "enable": {
				assertExpectedActive(record, input.expectedActiveDigest, "enable");
				const active = requireActiveDigest(record, input.digest, "enabled");
				requireStaged(record, active, roots, home);
				record.enabled = true;
				record.updatedAt = now;
				break;
			}
			case "remove": {
				assertExpectedActive(record, input.expectedActiveDigest, "remove");
				removeProvider(ledger, record, input.digest, now, home);
				break;
			}
			default:
				throw fail("conflict", `Unknown provider action "${input.action}".`);
		}
		writeLedger(ledger, home);
	});
}

function removeProvider(
	ledger: ProviderLedger,
	record: ProviderRecord,
	digest: string,
	now: string,
	home?: string,
): void {
	const leased = leasedKeys(home);
	if (digest && digest !== record.activeDigest) {
		if (!record.versions[digest]) {
			throw fail(
				"not-staged",
				`Provider "${record.id}" ${digest} is not on this machine.`,
			);
		}
		delete record.versions[digest];
		if (record.previousDigest === digest) delete record.previousDigest;
		record.updatedAt = now;
		if (leased.has(`${record.id}\0${digest}`)) {
			ledger.retained.push({ id: record.id, digest, removedAt: now });
		} else {
			fs.rmSync(packageDir(record.id, digest, home), {
				recursive: true,
				force: true,
			});
		}
		return;
	}
	if (digest) requireActiveDigest(record, digest, "removed");
	for (const versionDigest of Object.keys(record.versions)) {
		if (leased.has(`${record.id}\0${versionDigest}`)) {
			ledger.retained.push({
				id: record.id,
				digest: versionDigest,
				removedAt: now,
			});
		} else {
			fs.rmSync(packageDir(record.id, versionDigest, home), {
				recursive: true,
				force: true,
			});
		}
	}
	delete ledger.providers[record.id];
	collectGarbageLocked(ledger, home);
}

export function providerStoreDir(home?: string): string {
	return providersDir(home);
}
