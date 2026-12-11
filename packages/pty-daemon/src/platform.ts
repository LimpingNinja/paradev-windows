/**
 * True for a Windows named-pipe path. Node accepts these through the same
 * `net` path API as Unix sockets, but they are kernel objects: no directory to
 * create, no file to unlink or chmod, and `fs.existsSync` is always false.
 */
export function isNamedPipePath(value: string): boolean {
	return (
		value.startsWith("\\\\.\\pipe\\") || value.startsWith("//./pipe/")
	);
}
