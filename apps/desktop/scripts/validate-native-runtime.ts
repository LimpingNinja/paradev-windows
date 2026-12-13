/**
 * Build-time guard for native runtime dependencies.
 *
 * This fails early when:
 * 1) @parcel/watcher internals are accidentally bundled into dist/main
 *    (dynamic require risk)
 * 2) required native runtime packages are missing from apps/desktop/node_modules
 */

import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { distDirName } from "./dist-dir";
import ts from "@typescript/typescript6";
import {
	mainExternalizedDependencies,
	requiredMaterializedNodeModules,
} from "../runtime-dependencies";

const projectRoot = join(import.meta.dirname, "..");
const distDir = join(projectRoot, distDirName);
const allowedBareRequirePackages = new Set([
	"electron",
	...mainExternalizedDependencies,
]);
const builtinModuleSpecifiers = new Set([
	...builtinModules,
	...builtinModules
		.filter((specifier) => !specifier.startsWith("node:"))
		.map((specifier) => `node:${specifier}`),
]);

function fail(message: string): never {
	console.error(`[validate:native-runtime] ${message}`);
	process.exit(1);
}

function assertExists(path: string, reason: string): void {
	if (!existsSync(path)) {
		fail(`${reason}\nMissing path: ${path}`);
	}
}

function validateParcelWatcherNotBundled(): void {
	const sourceMapPath = join(distDir, "main", "index.js.map");
	assertExists(
		sourceMapPath,
		"Main bundle sourcemap not found. Run `bun run compile:app` first.",
	);

	const sourceMap = readFileSync(sourceMapPath, "utf8");
	if (sourceMap.includes("node_modules/.bun/@parcel+watcher@")) {
		fail(
			[
				"Detected bundled `@parcel/watcher` sources in dist/main/index.js.map.",
				"This usually causes runtime dynamic require failures in packaged apps.",
				"Ensure `@parcel/watcher` stays in `rollupOptions.external` for the main process.",
			].join("\n"),
		);
	}

	const distMainDir = join(distDir, "main");
	assertExists(
		distMainDir,
		"Main bundle output not found. Run `bun run compile:app` first.",
	);

	const jsFiles = collectFiles(distMainDir).filter((filePath) =>
		filePath.endsWith(".js"),
	);

	for (const filePath of jsFiles) {
		const content = readFileSync(filePath, "utf8");
		if (
			content.includes('commonjsRequire("@parcel/watcher-') ||
			content.includes("commonjsRequire(`@parcel/watcher-") ||
			content.includes('Could not dynamically require "@parcel/watcher-')
		) {
			fail(
				[
					"Detected bundled dynamic `@parcel/watcher-<platform>` require logic in dist/main output.",
					"This indicates watcher internals were bundled instead of externalized.",
					`Offending file: ${filePath}`,
				].join("\n"),
			);
		}
	}

	console.log(
		"[validate:native-runtime] OK: @parcel/watcher is not bundled into the main output",
	);
}

function validateWorkspacePackagesBundled(): void {
	const distMainDir = join(distDir, "main");
	assertExists(
		distMainDir,
		"Main bundle output not found. Run `bun run compile:app` first.",
	);

	const jsFiles = collectFiles(distMainDir).filter((filePath) =>
		filePath.endsWith(".js"),
	);

	for (const filePath of jsFiles) {
		const content = readFileSync(filePath, "utf8");
		const matches = content.matchAll(/require\(["'](@superset\/[^"']+)["']\)/g);
		for (const match of matches) {
			const specifier = match[1];
			// Native workspace packages that are explicitly externalized are allowed.
			if (specifier && allowedBareRequirePackages.has(specifier)) {
				continue;
			}
			fail(
				[
					"Detected externalized workspace package require in dist/main output.",
					"Workspace packages should be bundled for the desktop main process.",
					`Offending file: ${filePath}`,
					`Match: ${match[0]}`,
				].join("\n"),
			);
		}
	}

	console.log(
		"[validate:native-runtime] OK: workspace packages are bundled into the main output",
	);
}

function getPackageName(specifier: string): string {
	if (specifier.startsWith("@")) {
		const [scope, name] = specifier.split("/");
		return `${scope}/${name}`;
	}

	return specifier.split("/")[0] ?? specifier;
}

function isAllowedBareRequire(specifier: string): boolean {
	if (builtinModuleSpecifiers.has(specifier)) {
		return true;
	}

	return allowedBareRequirePackages.has(getPackageName(specifier));
}

function collectBareRequireSpecifiers(filePath: string): string[] {
	const content = readFileSync(filePath, "utf8");
	const sourceFile = ts.createSourceFile(
		filePath,
		content,
		ts.ScriptTarget.Latest,
		false,
		ts.ScriptKind.JS,
	);
	const specifiers: string[] = [];

	function visit(node: ts.Node): void {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === "require" &&
			node.arguments.length === 1
		) {
			const [argument] = node.arguments;
			if (argument && ts.isStringLiteralLike(argument)) {
				specifiers.push(argument.text);
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(sourceFile);

	return specifiers.filter(
		(specifier) => !specifier.startsWith(".") && !specifier.startsWith("/"),
	);
}

function validateOnlyExpectedExternalRequires(): void {
	const distMainDir = join(distDir, "main");
	assertExists(
		distMainDir,
		"Main bundle output not found. Run `bun run compile:app` first.",
	);

	const jsFiles = collectFiles(distMainDir).filter((filePath) =>
		filePath.endsWith(".js"),
	);
	const unexpectedRequires = new Map<string, Set<string>>();

	for (const filePath of jsFiles) {
		for (const specifier of collectBareRequireSpecifiers(filePath)) {
			if (isAllowedBareRequire(specifier)) {
				continue;
			}

			const existingFiles = unexpectedRequires.get(specifier) ?? new Set();
			existingFiles.add(filePath);
			unexpectedRequires.set(specifier, existingFiles);
		}
	}

	if (unexpectedRequires.size > 0) {
		const unexpectedList = [...unexpectedRequires.entries()]
			.sort(([left], [right]) => left.localeCompare(right))
			.map(
				([specifier, files]) =>
					`${specifier} (${[...files].sort().join(", ")})`,
			);
		fail(
			[
				"Detected unexpected external package requires in dist/main output.",
				"Only Node builtins, `electron`, and the explicit runtime/native allowlist may remain external.",
				...unexpectedList,
			].join("\n"),
		);
	}

	console.log(
		"[validate:native-runtime] OK: main output only contains expected external requires",
	);
}

function collectFiles(rootDir: string): string[] {
	const entries = readdirSync(rootDir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const fullPath = join(rootDir, entry.name);
		if (entry.isDirectory()) {
			files.push(...collectFiles(fullPath));
			continue;
		}
		files.push(fullPath);
	}
	return files;
}

function validateNativeModulesPrepared(): void {
	const nodeModulesDir = join(projectRoot, "node_modules");
	assertExists(
		nodeModulesDir,
		"node_modules not found. Run `bun install` and `bun run copy:native-modules` first.",
	);

	const requiredModules = [
		"@parcel/watcher/package.json",
		"detect-libc/package.json",
		"is-glob/package.json",
		"is-extglob/package.json",
		"picomatch/package.json",
		"node-addon-api/package.json",
	];
	for (const modulePath of requiredModules) {
		assertExists(
			join(nodeModulesDir, modulePath),
			"Required native runtime dependency is missing.",
		);
	}

	for (const moduleName of requiredMaterializedNodeModules) {
		const modulePath = join(nodeModulesDir, moduleName);
		assertExists(
			modulePath,
			"Required materialized runtime dependency is missing.",
		);
		if (lstatSync(modulePath).isSymbolicLink()) {
			fail(
				[
					"Required materialized runtime dependency is still a symlink.",
					`Dependency: ${moduleName}`,
					`Path: ${modulePath}`,
					"Run `bun run copy:native-modules` and ensure Bun store symlinks are replaced with real files.",
				].join("\n"),
			);
		}
	}
}

function getPlatformParcelWatcherCandidates(): string[] {
	if (process.platform === "darwin") {
		return [
			process.arch === "arm64"
				? "@parcel/watcher-darwin-arm64"
				: "@parcel/watcher-darwin-x64",
		];
	}

	if (process.platform === "linux") {
		if (process.arch === "arm64") {
			return [
				"@parcel/watcher-linux-arm64-glibc",
				"@parcel/watcher-linux-arm64-musl",
			];
		}
		if (process.arch === "arm") {
			return [
				"@parcel/watcher-linux-arm-glibc",
				"@parcel/watcher-linux-arm-musl",
			];
		}
		return [
			"@parcel/watcher-linux-x64-glibc",
			"@parcel/watcher-linux-x64-musl",
		];
	}

	if (process.platform === "win32") {
		if (process.arch === "arm64") {
			return ["@parcel/watcher-win32-arm64"];
		}
		if (process.arch === "ia32") {
			return ["@parcel/watcher-win32-ia32"];
		}
		return ["@parcel/watcher-win32-x64"];
	}

	if (process.platform === "android") {
		return ["@parcel/watcher-android-arm64"];
	}

	if (process.platform === "freebsd") {
		return ["@parcel/watcher-freebsd-x64"];
	}

	return [];
}

function validateParcelWatcherPrepared(): void {
	const nodeModulesDir = join(projectRoot, "node_modules");
	const platformCandidates = getPlatformParcelWatcherCandidates();
	if (platformCandidates.length === 0) {
		console.warn(
			`[validate:native-runtime] Skipping platform-specific @parcel/watcher check for ${process.platform}/${process.arch}`,
		);
		return;
	}

	const hasPlatformPackage = platformCandidates.some((pkg) =>
		existsSync(join(nodeModulesDir, pkg, "package.json")),
	);
	if (!hasPlatformPackage) {
		fail(
			[
				"Missing platform-specific @parcel/watcher package.",
				`Expected one of: ${platformCandidates.join(", ")}`,
				"Run `bun run copy:native-modules` and ensure optional dependencies are materialized.",
			].join("\n"),
		);
	}

	console.log(
		`[validate:native-runtime] OK: platform parcel watcher package present (${platformCandidates.join(" | ")})`,
	);
}

// Without these the browser pane still loads extensions, but with none of the
// Chrome APIs they call, and only a console error says so.
function validateBrowserExtensionPreloadsBuilt(): void {
	for (const file of [
		"main/chrome-extension-api.preload.js",
		"main/chrome-web-store.preload.js",
		"preload/browser-extension-shims.js",
	]) {
		assertExists(
			join(distDir, file),
			"Browser extension preload missing from the build. Run `bun run compile:app` first.",
		);
	}
	console.log(
		"[validate:native-runtime] OK: browser extension preloads present",
	);
}

// A file on disk says nothing about its ABI. Electron run as Node has the
// same NODE_MODULE_VERSION as the app, so it can load the staged binaries
// without opening a window.
const ABI_PROBE_SOURCE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const nodeModules = process.env.PROBE_NODE_MODULES;
const results = {};
function probe(name, fn) {
	try {
		results[name] = { ok: true, value: fn() };
	} catch (error) {
		results[name] = { ok: false, error: String((error && error.message) || error) };
	}
}
probe("better-sqlite3", () => {
	const Database = require(path.join(nodeModules, "better-sqlite3"));
	const db = new Database(":memory:");
	try {
		return db.prepare("select sqlite_version() as version").get().version;
	} finally {
		db.close();
	}
});
probe("node-pty", () => {
	const pty = require(path.join(nodeModules, "node-pty"));
	if (typeof pty.spawn !== "function") throw new Error("spawn is not a function");
	return "spawn";
});
probe("@parcel/watcher", () => {
	const watcher = require(path.join(nodeModules, "@parcel/watcher"));
	if (typeof watcher.subscribe !== "function") {
		throw new Error("subscribe is not a function");
	}
	return "subscribe";
});
probe("native-keymap", () => {
	const keymapPath = path.join(nodeModules, "native-keymap");
	const hasBinary = require("node:fs").existsSync(
		path.join(keymapPath, "build", "Release", "keymapping.node"),
	);
	const layout = require(keymapPath).getCurrentKeyboardLayout();
	return (hasBinary ? "binary:" : "fallback:") + (layout || "no-layout");
});
fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify(results));
`;

const REQUIRED_ABI_MODULES = ["better-sqlite3", "node-pty", "@parcel/watcher"];

type AbiProbeResult = Record<string, { ok: boolean; value?: string; error?: string }>;

function validateNativeModuleAbi(): void {
	// Other hosts rebuild natives inside electron-builder after this check.
	if (process.platform !== "win32") return;

	const electronPath = createRequire(import.meta.url)("electron") as string;
	if (!existsSync(electronPath)) {
		console.warn(
			"[validate:native-runtime] Skipping ABI probe: Electron is not installed",
		);
		return;
	}

	const probeDir = mkdtempSync(join(tmpdir(), "native-abi-probe-"));
	try {
		const probeFile = join(probeDir, "probe.cjs");
		const probeOut = join(probeDir, "probe.json");
		writeFileSync(probeFile, ABI_PROBE_SOURCE);
		const run = spawnSync(electronPath, [probeFile], {
			encoding: "utf8",
			env: {
				...process.env,
				ELECTRON_RUN_AS_NODE: "1",
				PROBE_NODE_MODULES: join(projectRoot, "node_modules"),
				PROBE_OUT: probeOut,
			},
			timeout: 60_000,
		});
		if (!existsSync(probeOut)) {
			const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
			fail(
				`Electron ABI probe produced no result.\n${output.slice(-2000)}`,
			);
		}
		const results = JSON.parse(readFileSync(probeOut, "utf8")) as AbiProbeResult;
		for (const moduleName of REQUIRED_ABI_MODULES) {
			const result = results[moduleName];
			if (!result?.ok) {
				fail(
					`${moduleName} does not load under Electron's ABI.\n${result?.error ?? "no result"}`,
				);
			}
		}
		const keymap = results["native-keymap"];
		if (keymap?.ok && keymap.value?.startsWith("binary:")) {
			console.log(
				`[validate:native-runtime] OK: native-keymap loads (${keymap.value.slice("binary:".length)})`,
			);
		} else {
			console.warn(
				"[validate:native-runtime] native-keymap has no loadable binary; keyboard layout falls back",
			);
		}
		console.log(
			"[validate:native-runtime] OK: native modules load under Electron's ABI",
		);
	} finally {
		rmSync(probeDir, { recursive: true, force: true });
	}
}

function main(): void {
	validateBrowserExtensionPreloadsBuilt();
	validateWorkspacePackagesBundled();
	validateOnlyExpectedExternalRequires();
	validateParcelWatcherNotBundled();
	validateNativeModulesPrepared();
	validateParcelWatcherPrepared();
	validateNativeModuleAbi();
	console.log("[validate:native-runtime] All checks passed");
}

main();
