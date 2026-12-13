import { expect, test } from "bun:test";
import { findDeepLinkInArgv } from "main/lib/deep-link";
import { desktopProtocols } from "./constants";
import {
	isProviderTestBuild,
	shouldSkipProtocolRegistration,
} from "./provider-test";

test("only the explicit Windows Provider-Test product selects the isolated entry", () => {
	expect(isProviderTestBuild("win32", "Paradev Provider-Test")).toBe(true);
	expect(isProviderTestBuild("win32", "Paradev")).toBe(false);
	expect(isProviderTestBuild("win32", "Paradev Canary")).toBe(false);
	expect(isProviderTestBuild("darwin", "Paradev Provider-Test")).toBe(false);
});

test("the Provider-Test sign-in scheme routes a bare browser callback without claiming release links", () => {
	const { scheme, register, accept } = desktopProtocols(undefined, true);
	expect(scheme).toBe("superset-provider-test");
	expect(register).toEqual([scheme]);
	const exe = "Paradev Provider-Test.exe";
	const callback = `${scheme}://auth/callback?state=synthetic&token=fixture&expiresAt=2099-01-01`;
	expect(findDeepLinkInArgv([exe, callback], accept)).toBe(callback);
	expect(
		findDeepLinkInArgv(
			[exe, "paradev://auth/callback", "superset://auth/callback"],
			accept,
		),
	).toBeUndefined();
});

test("normal release and workspace registrations are unchanged", () => {
	expect(desktopProtocols(undefined, false).register).toEqual([
		"superset",
		"paradev",
	]);
	expect(desktopProtocols("feature", false).register).toEqual([
		"superset-feature",
	]);
});

test("only the exact smoke flag on Provider-Test skips OS registration and still accepts callbacks", () => {
	const flag = "--provider-test-skip-registration";
	const url = "superset-provider-test://auth/callback?state=synthetic";
	const argv = ["Paradev Provider-Test.exe", flag, url];
	expect(shouldSkipProtocolRegistration(true, argv)).toBe(true);
	expect(
		findDeepLinkInArgv(argv, desktopProtocols(undefined, true).accept),
	).toBe(url);
	expect(shouldSkipProtocolRegistration(true, [url])).toBe(false);
	expect(shouldSkipProtocolRegistration(true, [`${flag}=false`])).toBe(false);
	expect(shouldSkipProtocolRegistration(false, argv)).toBe(false);
});
