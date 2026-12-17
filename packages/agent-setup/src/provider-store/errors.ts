export type ProviderStoreErrorCode =
	| "invalid-manifest"
	| "invalid-package"
	| "invalid-catalog"
	| "invalid-pack"
	| "untrusted"
	| "signature-invalid"
	| "unknown-publisher"
	| "revoked"
	| "not-found"
	| "not-staged"
	| "conflict"
	| "digest-mismatch"
	| "harness-conflict"
	| "reserved-identity"
	| "locked"
	| "corrupt-store"
	| "download-failed"
	| "expired-catalog";

export class ProviderStoreError extends Error {
	readonly code: ProviderStoreErrorCode;

	constructor(code: ProviderStoreErrorCode, message: string) {
		super(message);
		this.name = "ProviderStoreError";
		this.code = code;
	}
}

export function fail(
	code: ProviderStoreErrorCode,
	message: string,
): ProviderStoreError {
	return new ProviderStoreError(code, message);
}
