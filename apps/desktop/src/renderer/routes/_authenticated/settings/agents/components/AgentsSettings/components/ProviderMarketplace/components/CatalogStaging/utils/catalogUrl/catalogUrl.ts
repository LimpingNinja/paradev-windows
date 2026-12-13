export type CatalogUrlError = "empty" | "invalid" | "not-https";

export function validateCatalogUrl(
	value: string,
): { ok: true; url: string } | { ok: false; error: CatalogUrlError } {
	const url = value.trim();
	if (!url) return { ok: false, error: "empty" };
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return { ok: false, error: "invalid" };
	}
	if (parsed.protocol !== "https:") return { ok: false, error: "not-https" };
	if (!parsed.hostname) return { ok: false, error: "invalid" };
	return { ok: true, url };
}

export function isCatalogExpired(expiresAt: string, now = new Date()): boolean {
	const time = Date.parse(expiresAt);
	return !Number.isNaN(time) && time <= now.getTime();
}
