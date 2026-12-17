import { type CollisionDetection, closestCenter } from "@dnd-kit/core";

export function createSectionCollisionDetection(
	isKeyboardDrag: () => boolean,
): CollisionDetection {
	return (args) => {
		if (isKeyboardDrag() || !args.pointerCoordinates) {
			return closestCenter(args);
		}
		const { x, y } = args.pointerCoordinates;
		let top = Number.POSITIVE_INFINITY;
		let left = Number.POSITIVE_INFINITY;
		let right = Number.NEGATIVE_INFINITY;
		let bottom = Number.NEGATIVE_INFINITY;
		for (const rect of args.droppableRects.values()) {
			top = Math.min(top, rect.top);
			left = Math.min(left, rect.left);
			right = Math.max(right, rect.right);
			bottom = Math.max(bottom, rect.bottom);
		}
		if (x < left || x > right || y < top || y > bottom) return [];
		return closestCenter(args);
	};
}
