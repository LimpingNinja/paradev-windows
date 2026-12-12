import { describe, expect, test } from "bun:test";
import { findGitBash } from "./git-bash";

const files = (...paths: string[]) => {
	const set = new Set(paths.map((p) => p.toLowerCase()));
	return (p: string) => set.has(p.toLowerCase());
};

describe("findGitBash", () => {
	test("uses the bash next to git on PATH, not WSL's", () => {
		expect(
			findGitBash(
				{ Path: "C:\\Windows\\System32;D:\\Git\\cmd" },
				files(
					"C:\\Windows\\System32\\bash.exe",
					"D:\\Git\\cmd\\git.exe",
					"D:\\Git\\bin\\bash.exe",
				),
			),
		).toBe("D:\\Git\\bin\\bash.exe");
	});

	test("honors CLAUDE_CODE_GIT_BASH_PATH, then the default install", () => {
		expect(
			findGitBash(
				{ CLAUDE_CODE_GIT_BASH_PATH: "E:\\bash.exe", PATH: "" },
				files("E:\\bash.exe"),
			),
		).toBe("E:\\bash.exe");
		expect(
			findGitBash(
				{ ProgramFiles: "C:\\Program Files", PATH: "" },
				files("C:\\Program Files\\Git\\bin\\bash.exe"),
			),
		).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
		expect(findGitBash({ PATH: "" }, files())).toBeNull();
	});
});
