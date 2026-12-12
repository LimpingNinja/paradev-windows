import { describe, expect, it } from "bun:test";
import {
	getTaskbarBadgeText,
	renderTaskbarBadge,
	TASKBAR_BADGE_SIZE,
} from "./taskbar-badge";

function pixel(bitmap: Buffer, x: number, y: number) {
	const offset = (y * TASKBAR_BADGE_SIZE + x) * 4;
	return [...bitmap.subarray(offset, offset + 4)];
}

describe("getTaskbarBadgeText", () => {
	it("shows the count up to 9 and 9+ above", () => {
		expect(getTaskbarBadgeText(1, false)).toBe("1");
		expect(getTaskbarBadgeText(9, true)).toBe("9");
		expect(getTaskbarBadgeText(10, false)).toBe("9+");
		expect(getTaskbarBadgeText(250, false)).toBe("9+");
	});

	it("shows a dot or clears the badge when the count is 0", () => {
		expect(getTaskbarBadgeText(0, true)).toBe("");
		expect(getTaskbarBadgeText(0, false)).toBeNull();
	});
});

describe("renderTaskbarBadge", () => {
	it("draws a red disc with transparent corners", () => {
		const bitmap = renderTaskbarBadge("");
		expect(bitmap.length).toBe(TASKBAR_BADGE_SIZE * TASKBAR_BADGE_SIZE * 4);
		expect(pixel(bitmap, 0, 0)).toEqual([0, 0, 0, 0]);
		expect(pixel(bitmap, 16, 16)).toEqual([0x4d, 0x48, 0xe5, 255]);
	});

	it("draws the text in white", () => {
		// The stem of "1" runs down the middle of the badge.
		expect(pixel(renderTaskbarBadge("1"), 16, 16)).toEqual([
			255, 255, 255, 255,
		]);
		// The bar of "+" in "9+" crosses its glyph's middle row.
		expect(pixel(renderTaskbarBadge("9+"), 22, 16)).toEqual([
			255, 255, 255, 255,
		]);
	});
});
