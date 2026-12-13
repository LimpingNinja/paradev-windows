import path from "node:path";

export function normalizeAbsolutePath(input: string): string {
	const resolved = path.normalize(path.resolve(input));
	// Windows treats drive letters case-insensitively, but the string does not:
	// "c:\repo" and "C:\repo" would otherwise key the search-index cache and
	// its path map as two different trees.
	if (process.platform === "win32" && /^[a-z]:/.test(resolved)) {
		return `${resolved[0]?.toUpperCase()}${resolved.slice(1)}`;
	}
	return resolved;
}

/** Same path on this platform's filesystem (case-insensitive on Windows). */
export function isSamePath(a: string, b: string): boolean {
	const normalizedA = normalizeAbsolutePath(a);
	const normalizedB = normalizeAbsolutePath(b);
	if (normalizedA === normalizedB) return true;
	return (
		process.platform === "win32" &&
		normalizedA.toLowerCase() === normalizedB.toLowerCase()
	);
}

export function toRelativePath(rootPath: string, absolutePath: string): string {
	return path.relative(
		normalizeAbsolutePath(rootPath),
		normalizeAbsolutePath(absolutePath),
	);
}

export function isPathWithinRoot(
	rootPath: string,
	absolutePath: string,
): boolean {
	const normalizedRootPath = normalizeAbsolutePath(rootPath);
	const normalizedAbsolutePath = normalizeAbsolutePath(absolutePath);

	if (normalizedRootPath === normalizedAbsolutePath) {
		return true;
	}

	const relativePath = path.relative(
		normalizedRootPath,
		normalizedAbsolutePath,
	);

	return (
		relativePath !== ".." &&
		!relativePath.startsWith(`..${path.sep}`) &&
		!path.isAbsolute(relativePath)
	);
}
