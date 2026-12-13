import { describe, expect, it } from "bun:test";
import {
	isPathInside,
	isSamePath,
	isWithinWorkspacePath,
	shortenHomePath,
	toRelativeWorkspacePath,
} from "./absolute-paths";

describe("isWithinWorkspacePath", () => {
	const root = "/Users/dev/worktrees/my-branch";

	it("accepts the worktree root itself", () => {
		expect(isWithinWorkspacePath(root, root)).toBe(true);
		expect(isWithinWorkspacePath(`${root}/`, root)).toBe(true);
	});

	it("accepts paths nested inside the worktree", () => {
		expect(isWithinWorkspacePath(root, `${root}/src/components`)).toBe(true);
	});

	it("rejects paths outside the worktree", () => {
		expect(isWithinWorkspacePath(root, "/Users/dev/Downloads")).toBe(false);
		expect(isWithinWorkspacePath(root, "/tmp")).toBe(false);
	});

	it("rejects sibling paths sharing the root as a prefix", () => {
		expect(
			isWithinWorkspacePath(root, "/Users/dev/worktrees/my-branch-2"),
		).toBe(false);
	});

	it("normalizes separators and windows drive letters", () => {
		expect(isWithinWorkspacePath("C:\\repo", "c:/repo/src")).toBe(true);
	});

	it("collapses dot segments so traversal can't fake containment", () => {
		expect(isWithinWorkspacePath(root, `${root}/../outside`)).toBe(false);
		expect(isWithinWorkspacePath(root, `${root}/./src/../apps`)).toBe(true);
		expect(
			isWithinWorkspacePath(root, "/Users/dev/../dev/worktrees/my-branch/apps"),
		).toBe(true);
	});
});

describe("path comparison", () => {
	it("treats Windows paths as case-insensitive with mixed separators", () => {
		expect(isSamePath("C:\\Repo\\src\\", "c:/repo/SRC")).toBe(true);
		expect(isPathInside("C:\\Repo", "c:/repo/src/a.ts")).toBe(true);
		expect(isWithinWorkspacePath("C:\\Repo", "c:\\REPO\\src")).toBe(true);
		expect(toRelativeWorkspacePath("C:\\Repo", "c:\\repo\\src\\a.ts")).toBe(
			"src/a.ts",
		);
	});

	it("preserves filename spelling on a network share and keeps it distinct from a POSIX root", () => {
		const root = "\\\\Server\\Share\\Repo";
		expect(
			toRelativeWorkspacePath(root, "//server/share/repo/Src/Main.ts"),
		).toBe("Src/Main.ts");
		expect(isSamePath(root, "/server/share/repo")).toBe(false);
		expect(isPathInside(root, "\\\\server\\share\\repo2\\a")).toBe(false);
	});

	it("keeps POSIX paths case-sensitive", () => {
		expect(isSamePath("/repo/a", "/Repo/a")).toBe(false);
		expect(isPathInside("/repo", "/Repo/a")).toBe(false);
	});

	it("does not treat the directory or a sibling prefix as inside", () => {
		expect(isPathInside("/repo", "/repo")).toBe(false);
		expect(isPathInside("/repo", "/repo-2/a")).toBe(false);
	});

	it("shortens paths under the home directory", () => {
		expect(shortenHomePath("/Users/me/code", "/Users/me")).toBe("~/code");
		expect(shortenHomePath("c:\\users\\me\\code", "C:\\Users\\Me\\")).toBe(
			"~\\code",
		);
		expect(shortenHomePath("/Users/me2", "/Users/me")).toBe("/Users/me2");
	});
});
