import {
	type UserContent,
	wrapHiddenText,
} from "../../../packages/chat/src/protocol";
import { attachedFilesBlock } from "../../../packages/chat-runtime/src/harness/attachedFiles";
import type { ResolveAttachment } from "../../../packages/chat-runtime/src/harness/types";

export async function turnInput(
	content: UserContent[],
	resolve: ResolveAttachment | undefined,
	skills: Set<string>,
) {
	const input: Record<string, string>[] = [];
	const files: { name: string; path: string }[] = [];
	const visible: string[] = [];
	for (const part of content) {
		if (part.type === "text") {
			if (part.hidden) {
				input.push({ type: "text", text: wrapHiddenText(part.text) });
				continue;
			}
			const match =
				visible.length === 0
					? /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(part.text)
					: null;
			if (match?.[1] && skills.has(match[1])) {
				input.push({
					type: "skill",
					selector: match[1],
					arguments: match[2] ?? "",
				});
			} else input.push({ type: "text", text: part.text });
			visible.push(part.text);
			continue;
		}
		const file = await resolve?.(part);
		if (!file) throw new Error(`Could not read attachment ${part.name}`);
		if (file.mimeType.startsWith("image/") && file.data) {
			input.push({
				type: "image",
				mediaType: file.mimeType,
				base64Data: file.data,
			});
		} else files.push({ name: part.name, path: file.path });
	}
	if (files.length)
		input.push({ type: "text", text: attachedFilesBlock(files) });
	return { input, displayText: visible.join("\n") };
}
