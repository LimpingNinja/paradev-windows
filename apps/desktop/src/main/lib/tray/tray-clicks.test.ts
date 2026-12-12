import { describe, expect, it } from "bun:test";
import { createTrayClickHandler, isTraySupported } from "./tray-clicks";

function setup() {
	const calls: string[] = [];
	const timers = new Map<number, () => void>();
	let nextTimer = 0;
	const handler = createTrayClickHandler({
		onClick: () => calls.push("menu"),
		onDoubleClick: () => calls.push("window"),
		schedule: (callback) => {
			timers.set(nextTimer, callback);
			return nextTimer++;
		},
		cancel: (timer) => timers.delete(timer),
	});
	const flush = () => {
		for (const [timer, callback] of timers) {
			timers.delete(timer);
			callback();
		}
	};
	return { calls, handler, flush };
}

describe("createTrayClickHandler", () => {
	it("opens the menu after a single click", () => {
		const { calls, handler, flush } = setup();
		handler.click();
		expect(calls).toEqual([]);
		flush();
		expect(calls).toEqual(["menu"]);
	});

	it("shows only the window on a double click", () => {
		const { calls, handler, flush } = setup();
		handler.click();
		handler.click();
		handler.doubleClick();
		flush();
		expect(calls).toEqual(["window"]);
	});
});

describe("isTraySupported", () => {
	it("enables the tray on macOS and Windows only", () => {
		expect(isTraySupported("darwin")).toBe(true);
		expect(isTraySupported("win32")).toBe(true);
		expect(isTraySupported("linux")).toBe(false);
	});
});
