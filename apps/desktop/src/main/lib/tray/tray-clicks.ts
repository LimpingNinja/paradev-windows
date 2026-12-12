const TRAY_DOUBLE_CLICK_MS = 250;

export function isTraySupported(platform: NodeJS.Platform): boolean {
	return platform === "darwin" || platform === "win32";
}

/**
 * Tells a single click from a double click. Windows sends `click` for each
 * click of a double click, and a menu opened by the first would swallow the second.
 */
export function createTrayClickHandler<Timer>({
	onClick,
	onDoubleClick,
	delayMs = TRAY_DOUBLE_CLICK_MS,
	schedule,
	cancel,
}: {
	onClick: () => void;
	onDoubleClick: () => void;
	delayMs?: number;
	schedule: (callback: () => void, ms: number) => Timer;
	cancel: (timer: Timer) => void;
}) {
	let pending: Timer | null = null;
	const clear = () => {
		if (pending !== null) cancel(pending);
		pending = null;
	};
	return {
		click: () => {
			clear();
			pending = schedule(() => {
				pending = null;
				onClick();
			}, delayMs);
		},
		doubleClick: () => {
			clear();
			onDoubleClick();
		},
	};
}
