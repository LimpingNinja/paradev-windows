export const MAX_PACK_FILE_BYTES = 32 * 1024 * 1024;

export type PackTrust = "unsigned" | "trusted" | "untrusted-signed";
export type PackFileError = "empty" | "extension" | "too-large";

export function validatePackFile(
	file: { name: string; size: number } | null | undefined,
): { ok: true } | { ok: false; error: PackFileError } {
	if (!file || file.size === 0) return { ok: false, error: "empty" };
	if (!file.name.toLowerCase().endsWith(".pack.json")) {
		return { ok: false, error: "extension" };
	}
	if (file.size > MAX_PACK_FILE_BYTES) {
		return { ok: false, error: "too-large" };
	}
	return { ok: true };
}

export function canStagePack(
	preview: { trust: PackTrust } | null,
	trustConfirmed: boolean,
): boolean {
	if (!preview) return false;
	if (preview.trust === "trusted") return true;
	if (preview.trust === "unsigned") return trustConfirmed;
	return false;
}
