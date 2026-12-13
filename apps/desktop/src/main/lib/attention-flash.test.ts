import { describe, expect, it } from "bun:test";
import { type FlashableWindow, flashForAttention } from "./attention-flash";

function fakeWindow({ focused = false } = {}) {
	const flashes: boolean[] = [];
	let onFocus: (() => void) | undefined;
	const window: FlashableWindow = {
		isDestroyed: () => false,
		isFocused: () => focused,
		flashFrame: (flag) => flashes.push(flag),
		removeListener: (_event, listener) => {
			if (onFocus === listener) onFocus = undefined;
		},
		once: (_event, listener) => {
			onFocus = listener;
		},
	};
	return { window, flashes, focus: () => onFocus?.() };
}

describe("flashForAttention", () => {
	it("flashes until the window is focused", () => {
		const { window, flashes, focus } = fakeWindow();
		const scheduled: number[] = [];
		flashForAttention(window, {
			untilFocused: true,
			schedule: (_callback, ms) => scheduled.push(ms),
		});

		expect(flashes).toEqual([true]);
		expect(scheduled).toEqual([]);
		focus();
		expect(flashes).toEqual([true, false]);
	});

	it("stops a single flash after the given time", () => {
		const { window, flashes } = fakeWindow();
		flashForAttention(window, {
			untilFocused: false,
			onceDurationMs: 10,
			schedule: (callback, ms) => {
				expect(ms).toBe(10);
				callback();
			},
		});

		expect(flashes).toEqual([true, false]);
	});

	it("ignores an earlier timer after a second notification", () => {
		const { window, flashes, focus } = fakeWindow();
		let timer: (() => void) | undefined;
		flashForAttention(window, {
			untilFocused: false,
			schedule: (fn) => {
				timer = fn;
			},
		});
		flashForAttention(window, { untilFocused: true });
		timer?.();
		expect(flashes).toEqual([true, true]);
		focus();
		expect(flashes.at(-1)).toBe(false);
	});

	it("does not flash a focused window", () => {
		const { window, flashes } = fakeWindow({ focused: true });
		flashForAttention(window, { untilFocused: true });

		expect(flashes).toEqual([]);
	});
});
