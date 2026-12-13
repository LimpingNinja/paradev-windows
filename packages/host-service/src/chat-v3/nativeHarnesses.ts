import type { HarnessFactory, ResolveAttachment } from "@superset/chat-runtime";
import type { HostDb } from "../db";

export function nativeHarnesses(
	_db: HostDb,
	_resolveAttachment: ResolveAttachment,
): Map<string, HarnessFactory> {
	return new Map();
}
