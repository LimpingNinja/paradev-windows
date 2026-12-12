export interface FlashableWindow {
	isDestroyed(): boolean;
	isFocused(): boolean;
	flashFrame(flag: boolean): void;
	removeListener(event: "focus", listener: () => void): unknown;
	once(event: "focus", listener: () => void): unknown;
}

const pending = new WeakMap<FlashableWindow, () => void>();
const ONCE_FLASH_MS = 3000;

/** Windows' counterpart of a Dock bounce: flash the taskbar button. */
export function flashForAttention(
	window: FlashableWindow,
	{
		untilFocused,
		onceDurationMs = ONCE_FLASH_MS,
		schedule = setTimeout,
	}: {
		untilFocused: boolean;
		onceDurationMs?: number;
		schedule?: (callback: () => void, ms: number) => unknown;
	},
): void {
	if (window.isDestroyed() || window.isFocused()) return;
	const previous = pending.get(window);
	if (previous) window.removeListener("focus", previous);
	const stop = () => {
		if (pending.get(window) !== stop) return;
		pending.delete(window);
		window.removeListener("focus", stop);
		if (!window.isDestroyed()) window.flashFrame(false);
	};
	pending.set(window, stop);
	window.flashFrame(true);
	window.once("focus", stop);
	if (!untilFocused) schedule(stop, onceDurationMs);
}
