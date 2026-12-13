import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveAppHomeDir } from "@superset/agent-setup/paths";
import { runMigrations } from "@superset/shared/sqlite-migrations";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { ptyDaemonSocketPath } from "../src/daemon/DaemonSupervisor.ts";
import {
	isForeignPtyDaemonManifest,
	ptyDaemonManifestDir,
	readPtyDaemonManifest,
	writePtyDaemonManifest,
} from "../src/daemon/manifest.ts";

const ORG = "org-shared-across-profiles";
const MIGRATIONS_FOLDER = resolve(import.meta.dir, "../drizzle");

let homeA: string;
let homeB: string;
let savedSuperset: string | undefined;
let savedParadev: string | undefined;

function useHomeA() {
	process.env.SUPERSET_HOME_DIR = homeA;
	delete process.env.PARADEV_HOME_DIR;
}

function useHomeB() {
	delete process.env.SUPERSET_HOME_DIR;
	process.env.PARADEV_HOME_DIR = homeB;
}

beforeEach(() => {
	savedSuperset = process.env.SUPERSET_HOME_DIR;
	savedParadev = process.env.PARADEV_HOME_DIR;
	homeA = realpathSync(mkdtempSync(join(tmpdir(), "profile-home-a-")));
	homeB = realpathSync(mkdtempSync(join(tmpdir(), "profile-home-b-")));
});

afterEach(async () => {
	Bun.gc(true);
	await Bun.sleep(50);
	if (savedSuperset === undefined) delete process.env.SUPERSET_HOME_DIR;
	else process.env.SUPERSET_HOME_DIR = savedSuperset;
	if (savedParadev === undefined) delete process.env.PARADEV_HOME_DIR;
	else process.env.PARADEV_HOME_DIR = savedParadev;
	rmSync(homeA, {
		recursive: true,
		force: true,
		maxRetries: 5,
		retryDelay: 50,
	});
	rmSync(homeB, {
		recursive: true,
		force: true,
		maxRetries: 5,
		retryDelay: 50,
	});
});

function openHostDb(dbPath: string, marker: string): Database {
	mkdirSync(dirname(dbPath), { recursive: true });
	const sqlite = new Database(dbPath, { create: true });
	sqlite.run("PRAGMA foreign_keys = OFF");
	runMigrations(drizzle(sqlite), MIGRATIONS_FOLDER);
	sqlite.run("CREATE TABLE profile_marker (value TEXT)");
	sqlite.query("INSERT INTO profile_marker VALUES (?)").run(marker);
	return sqlite;
}

function readMarker(db: Database): string {
	const row = db.query("SELECT value FROM profile_marker").get() as {
		value: string;
	};
	return row.value;
}

describe("two app homes with the same org", () => {
	it("keeps host.db, manifests and daemon sockets in their own home", async () => {
		const { CHAT_DB_FILENAME } = await import("@superset/chat-runtime");

		useHomeA();
		expect(resolveAppHomeDir()).toBe(homeA);
		const dirA = ptyDaemonManifestDir(ORG);
		const hostDbA = join(dirA, "host.db");
		const socketA = ptyDaemonSocketPath(ORG);
		const dbA = openHostDb(hostDbA, "home-a");
		writePtyDaemonManifest({
			pid: 1111,
			socketPath: socketA,
			protocolVersions: [1],
			startedAt: 1,
			organizationId: ORG,
		});
		const manifestA = readPtyDaemonManifest(ORG);

		useHomeB();
		expect(resolveAppHomeDir()).toBe(homeB);
		const dirB = ptyDaemonManifestDir(ORG);
		const hostDbB = join(dirB, "host.db");
		const socketB = ptyDaemonSocketPath(ORG);
		const dbB = openHostDb(hostDbB, "home-b");
		writePtyDaemonManifest({
			pid: 2222,
			socketPath: socketB,
			protocolVersions: [1],
			startedAt: 2,
			organizationId: ORG,
		});
		const manifestB = readPtyDaemonManifest(ORG);

		try {
			expect(dirA).toBe(join(homeA, "host", ORG));
			expect(dirB).toBe(join(homeB, "host", ORG));
			expect(existsSync(hostDbA)).toBe(true);
			expect(existsSync(hostDbB)).toBe(true);
			expect(readMarker(dbA)).toBe("home-a");
			expect(readMarker(dbB)).toBe("home-b");
			const tablesA = dbA
				.query(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workspaces'",
				)
				.all();
			expect(tablesA).toHaveLength(1);

			expect(socketA).not.toBe(socketB);
			expect(manifestA?.pid).toBe(1111);
			expect(manifestA?.homeDir).toBe(homeA);
			expect(manifestB?.pid).toBe(2222);
			expect(manifestB?.homeDir).toBe(homeB);
			expect(isForeignPtyDaemonManifest(manifestA as never)).toBe(true);
			expect(isForeignPtyDaemonManifest(manifestB as never)).toBe(false);

			expect(join(dirname(hostDbA), CHAT_DB_FILENAME)).toBe(
				join(homeA, "host", ORG, CHAT_DB_FILENAME),
			);
			expect(join(dirname(hostDbB), CHAT_DB_FILENAME)).toBe(
				join(homeB, "host", ORG, CHAT_DB_FILENAME),
			);
		} finally {
			dbA.run("PRAGMA wal_checkpoint(TRUNCATE)");
			dbB.run("PRAGMA wal_checkpoint(TRUNCATE)");
			dbA.close();
			dbB.close();
		}
	});

	it("resolves either alias, and both aliases agree after boot normalization", async () => {
		const { moveLegacyAppHome } = await import(
			"@superset/agent-setup/legacy-home-move"
		);
		const envA: NodeJS.ProcessEnv = { PARADEV_HOME_DIR: homeA };
		expect(moveLegacyAppHome(envA).homeDir).toBe(homeA);
		expect(envA.SUPERSET_HOME_DIR).toBe(homeA);
		expect(envA.PARADEV_HOME_DIR).toBe(homeA);
		expect(resolveAppHomeDir(envA)).toBe(homeA);
		expect(resolveAppHomeDir({ SUPERSET_HOME_DIR: homeB })).toBe(homeB);
	});
});
