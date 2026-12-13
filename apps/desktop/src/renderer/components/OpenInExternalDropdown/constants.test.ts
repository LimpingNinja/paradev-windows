import { describe, expect, test } from "bun:test";
import {
	getPlatformAppOptions,
	type OpenInExternalAppOption,
} from "./constants";

const option = (
	id: OpenInExternalAppOption["id"],
	platforms?: OpenInExternalAppOption["platforms"],
): OpenInExternalAppOption => ({
	id,
	label: id,
	lightIcon: "",
	darkIcon: "",
	platforms,
});

describe("getPlatformAppOptions", () => {
	const options = [
		option("finder"),
		option("terminal"),
		option("iterm", ["mac"]),
		option("ghostty", ["mac", "linux"]),
	];

	test("hides macOS-only apps and names the system apps on Windows", () => {
		const result = getPlatformAppOptions(options, "windows");
		expect(result.map((o) => [o.id, o.label])).toEqual([
			["finder", "File Explorer"],
			["terminal", "Windows Terminal"],
		]);
	});

	test("keeps every app on macOS", () => {
		const result = getPlatformAppOptions(options, "mac");
		expect(result.map((o) => o.label)).toEqual([
			"Finder",
			"Terminal",
			"iterm",
			"ghostty",
		]);
	});
});
