import { describe, expect, it } from "bun:test";
import type { CollisionDetection } from "@dnd-kit/core";
import { createSectionCollisionDetection } from "./sectionCollisionDetection";

type CollisionArgs = Parameters<CollisionDetection>[0];

function rect(top: number) {
	return { width: 200, height: 28, top, left: 0, right: 200, bottom: top + 28 };
}

function args(point: { x: number; y: number } | null): CollisionArgs {
	const droppableRects = new Map([
		["chat-1", rect(0)],
		["chat-2", rect(30)],
	]);
	return {
		active: { id: "chat-1" },
		collisionRect: rect(120),
		droppableRects,
		droppableContainers: [...droppableRects.keys()].map((id) => ({ id })),
		pointerCoordinates: point,
	} as unknown as CollisionArgs;
}

describe("createSectionCollisionDetection", () => {
	it("reports no target when a pointer drop is below its own section", () => {
		const collide = createSectionCollisionDetection(() => false);
		expect(collide(args({ x: 100, y: 140 }))).toEqual([]);
	});

	it("reports no target when a pointer drop is beside its own section", () => {
		const collide = createSectionCollisionDetection(() => false);
		expect(collide(args({ x: 320, y: 40 }))).toEqual([]);
	});

	it("keeps closest-row targeting while the pointer stays in the section", () => {
		const collide = createSectionCollisionDetection(() => false);
		expect(collide(args({ x: 100, y: 44 }))[0]?.id).toBe("chat-2");
	});

	it("keeps keyboard targeting even without a pointer inside the section", () => {
		const keyboard = createSectionCollisionDetection(() => true);
		expect(keyboard(args({ x: 100, y: 140 }))[0]?.id).toBe("chat-2");
		const noPointer = createSectionCollisionDetection(() => false);
		expect(noPointer(args(null))[0]?.id).toBe("chat-2");
	});
});
