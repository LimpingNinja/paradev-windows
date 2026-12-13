import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
	normalizeWindowsPathEnv,
	resolveAppHomeDir,
	withPathDirs,
} from "./paths";

describe("resolveAppHomeDir", () => {
	test("resolves each alias to an absolute home, independently per env", () => {
		const a = path.join(path.sep, "tmp", "home-a");
		const b = path.join(path.sep, "tmp", "home-b");
		expect(resolveAppHomeDir({ SUPERSET_HOME_DIR: a })).toBe(path.resolve(a));
		expect(resolveAppHomeDir({ PARADEV_HOME_DIR: b })).toBe(path.resolve(b));
		expect(resolveAppHomeDir({ SUPERSET_HOME_DIR: "relative-home" })).toBe(
			path.resolve("relative-home"),
		);
	});
});

describe("normalizeWindowsPathEnv", () => {
	test("canonicalizes Windows Path without changing its search order", () => {
		const value = 'C:\\Windows;"C:\\Program Files\\Tools"';
		const original = { Path: value, HOME: "C:\\Users\\test" };
		expect(normalizeWindowsPathEnv(original, "win32")).toEqual({
			PATH: value,
			HOME: original.HOME,
		});
		expect(original.Path).toBe(value);
	});

	test("keeps the canonical key when Windows PATH aliases disagree", () => {
		expect(
			normalizeWindowsPathEnv(
				{ Path: "C:\\Stale", PATH: "C:\\Tools" },
				"win32",
			),
		).toEqual({ PATH: "C:\\Tools" });
	});

	test("preserves case-sensitive shell variables on POSIX", () => {
		const env = { Path: "/other", PATH: "/bin" };
		expect(normalizeWindowsPathEnv(env, "darwin")).toEqual(env);
	});
});

describe("withPathDirs", () => {
	test("moves first dirs to the front and last dirs to the end, once each", () => {
		const env = {
			Path: ["/tools", "/usr/bin", "/bin", "/wrappers"].join(path.delimiter),
		};
		const key = process.platform === "win32" ? "PATH" : "Path";
		expect(
			withPathDirs(env, { first: ["/wrappers"], last: ["/tools"] }),
		).toEqual({
			[key]: ["/wrappers", "/usr/bin", "/bin", "/tools"].join(path.delimiter),
		});
	});
});
