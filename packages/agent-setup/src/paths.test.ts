import { describe, expect, test } from "bun:test";
import path from "node:path";
import { resolveAppHomeDir, withPathDirs } from "./paths";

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

describe("withPathDirs", () => {
	test("moves first dirs to the front and last dirs to the end, once each", () => {
		const env = {
			Path: ["/tools", "/usr/bin", "/bin", "/wrappers"].join(path.delimiter),
		};
		expect(
			withPathDirs(env, { first: ["/wrappers"], last: ["/tools"] }),
		).toEqual({
			Path: ["/wrappers", "/usr/bin", "/bin", "/tools"].join(path.delimiter),
		});
	});
});
