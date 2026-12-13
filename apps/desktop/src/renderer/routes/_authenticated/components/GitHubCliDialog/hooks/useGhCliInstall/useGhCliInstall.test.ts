import { describe, expect, test } from "bun:test";
import { ghInstallRoute } from "./useGhCliInstall";

describe("ghInstallRoute", () => {
	test("waits while package manager detection runs off macOS, so package manager users are not sent to the website", () => {
		expect(
			ghInstallRoute({
				isMac: false,
				packageManager: { pending: true, installed: undefined },
			}),
		).toBe("pending");
	});

	test("uses the in-app installer on macOS or with a package manager, and the website otherwise", () => {
		expect(
			ghInstallRoute({
				isMac: true,
				packageManager: { pending: true, installed: undefined },
			}),
		).toBe("dialog");
		expect(
			ghInstallRoute({
				isMac: false,
				packageManager: { pending: false, installed: true },
			}),
		).toBe("dialog");
		expect(
			ghInstallRoute({
				isMac: false,
				packageManager: { pending: false, installed: false },
			}),
		).toBe("website");
		expect(
			ghInstallRoute({
				isMac: false,
				packageManager: { pending: false, installed: undefined },
			}),
		).toBe("website");
	});
});
