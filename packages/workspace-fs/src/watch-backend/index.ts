import { chokidarWatchBackend } from "./chokidar-backend";
import { parcelWatchBackend } from "./parcel-backend";
import type { NativeWatchBackend } from "./types";

export { chokidarWatchBackend } from "./chokidar-backend";
export { createIgnoreMatcher } from "./ignore-matcher";
export { parcelWatchBackend } from "./parcel-backend";
export type {
	NativeWatchBackend,
	NativeWatchEvent,
	NativeWatchRequest,
	NativeWatchSubscription,
} from "./types";

/**
 * @parcel/watcher's inotify backend takes the whole process down: a signal
 * landing on its thread makes `poll()` fail with EINTR, and its error path
 * destroys the backend from inside that thread (deadlock or SIGSEGV in
 * `InotifyBackend::~InotifyBackend`). On Windows its native addon can crash
 * the process (0xC0000005) under rapid attach/detach, in Bun and in
 * Electron-as-Node alike. Its FSEvents backend on macOS has no such failure,
 * so only macOS keeps parcel.
 */
export function defaultWatchBackend(): NativeWatchBackend {
	return process.platform === "win32" || process.platform === "linux"
		? chokidarWatchBackend
		: parcelWatchBackend;
}
