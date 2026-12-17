import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type BlockedChat, BlockedChatsList } from "./BlockedChatsList";

afterEach(cleanup);

const AMBIGUOUS: BlockedChat = {
	sessionId: "chat-1",
	title: "Fix the flaky test",
	blocked: "ambiguous",
	harness: "claude-acp",
	queuedCount: 1,
	pausedCount: 0,
	interrupted: true,
};

const MISSING: BlockedChat = {
	sessionId: "chat-2",
	title: null,
	blocked: "missing-provider",
	harness: "devin-acp",
	queuedCount: 0,
	pausedCount: 2,
	interrupted: false,
};

test("an ambiguous chat is sent again only after the consent step", () => {
	const retried: string[] = [];
	render(
		<BlockedChatsList
			chats={[AMBIGUOUS]}
			onRetry={(id) => retried.push(id)}
			onDiscard={() => {}}
		/>,
	);

	fireEvent.click(screen.getByRole("button", { name: "Send again…" }));
	expect(retried).toEqual([]);
	expect(screen.getByText(/may run the same prompt twice/)).toBeTruthy();

	fireEvent.click(screen.getByRole("button", { name: "Send again" }));
	expect(retried).toEqual(["chat-1"]);
});

test("restoring a provider does not authorize resending uncertain work", () => {
	const retried: string[] = [];
	render(
		<BlockedChatsList
			chats={[{ ...MISSING, uncertainCount: 1 }]}
			onRetry={(id, confirmed) => retried.push(`${id}:${confirmed}`)}
			onDiscard={() => {}}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Send again…" }));
	expect(retried).toEqual([]);
	fireEvent.click(screen.getByRole("button", { name: "Send again" }));
	expect(retried).toEqual(["chat-2:true"]);
});

test("a blocked chat is discarded only after its own confirmation, and Cancel keeps it", () => {
	const discarded: string[] = [];
	render(
		<BlockedChatsList
			chats={[AMBIGUOUS, MISSING]}
			onRetry={() => {}}
			onDiscard={(id) => discarded.push(id)}
		/>,
	);

	const discards = screen.getAllByRole("button", { name: "Discard" });
	fireEvent.click(discards[0] as HTMLElement);
	expect(discarded).toEqual([]);
	fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
	expect(discarded).toEqual([]);

	fireEvent.click(
		screen.getAllByRole("button", { name: "Discard" })[0] as HTMLElement,
	);
	fireEvent.click(screen.getByRole("button", { name: "Discard chat" }));
	expect(discarded).toEqual(["chat-1"]);
});

test("a missing provider can be retried directly and explains how to restore it", () => {
	const retried: string[] = [];
	render(
		<BlockedChatsList
			chats={[MISSING]}
			onRetry={(id) => retried.push(id)}
			onDiscard={() => {}}
		/>,
	);

	expect(screen.getByText(/Install or\sre-enable its provider/)).toBeTruthy();
	expect(screen.getByText(/2 prompts are saved and waiting/)).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(retried).toEqual(["chat-2"]);
});
