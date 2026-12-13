import { describe, expect, test } from "bun:test";
import {
	DEFAULT_PROVIDER_WORKER_LIMITS,
	encodeFrame,
	LineSplitter,
	parseFrameLine,
	validateAdapterEvent,
	validateBoundedJson,
	validateHelloResult,
	validateHistoryResult,
	validateUserContent,
} from "./protocol";

const limits = DEFAULT_PROVIDER_WORKER_LIMITS;

describe("provider worker protocol", () => {
	test("encodes and parses a frame", () => {
		const line = encodeFrame(
			{ jsonrpc: "2.0", id: "h:1", method: "hello", params: { apiMin: 1 } },
			limits,
		);
		const frame = parseFrameLine(line, limits);
		expect(frame.method).toBe("hello");
		expect(frame.id).toBe("h:1");
	});

	test("rejects an oversized frame on encode and parse", () => {
		const small = { ...limits, maxFrameBytes: 64 };
		expect(() =>
			encodeFrame({ jsonrpc: "2.0", method: "x".repeat(100) }, small),
		).toThrow("size limit");
		expect(() => parseFrameLine("x".repeat(100), small)).toThrow("size limit");
	});

	test("rejects a frame that is not JSON-RPC 2.0", () => {
		expect(() => parseFrameLine(JSON.stringify({ hello: 1 }), limits)).toThrow(
			"jsonrpc",
		);
		expect(() => parseFrameLine("not json", limits)).toThrow("not valid JSON");
	});

	test("splits lines across chunks and strips carriage returns", () => {
		const splitter = new LineSplitter(limits);
		expect(splitter.push('{"a":"café"')).toEqual([]);
		expect(splitter.push('}\r\n{"b":2}\n')).toEqual([
			'{"a":"café"}',
			'{"b":2}',
		]);
	});

	test("accepts each event kind and rejects malformed events", () => {
		expect(
			validateAdapterEvent({
				kind: "item",
				turnId: "t1",
				item: { id: "i1", kind: "agent_message", startedAtMs: 1, text: "hi" },
			}).kind,
		).toBe("item");
		expect(
			validateAdapterEvent({
				kind: "turn",
				turn: { id: "t1", status: "running", startedAtMs: 1 },
			}).kind,
		).toBe("turn");
		expect(() =>
			validateAdapterEvent({
				kind: "turn",
				turn: { id: "t1", status: "exploded", startedAtMs: 1 },
			}),
		).toThrow("turn.status");
		expect(() => validateAdapterEvent({ kind: "item", turnId: "t1" })).toThrow(
			"event.item",
		);
		expect(() =>
			validateAdapterEvent({
				kind: "delta",
				delta: { type: "nope", itemId: "i1", append: "x" },
			}),
		).toThrow("delta.type");
		expect(() => validateAdapterEvent({ kind: "mystery" })).toThrow(
			"event.kind",
		);
	});

	test("validates user content and attachment identity", () => {
		expect(validateUserContent([{ type: "text", text: "hi" }])).toHaveLength(1);
		expect(() =>
			validateUserContent([
				{ type: "attachment", name: "a.png", mimeType: "image/png" },
			]),
		).toThrow("attachment needs an id");
	});

	test("checks the hello nonce and api range", () => {
		expect(
			validateHelloResult({ api: 1, nonce: "n1", features: [] }, "n1").api,
		).toBe(1);
		expect(() =>
			validateHelloResult({ api: 1, nonce: "other", features: [] }, "n1"),
		).toThrow("nonce");
		expect(() =>
			validateHelloResult({ api: 99, nonce: "n1", features: [] }, "n1"),
		).toThrow("not supported");
	});

	test("accepts bounded large history and rejects oversized rows", () => {
		const rows = Array.from({ length: 1667 }, (_, index) => ({
			id: `row-${index}`,
			startedAt: "2026-01-01T00:00:00.000Z",
			endedAt: "2026-01-01T00:01:00.000Z",
			model: "fixture-1",
			providerSessionId: `session-${index}`,
			sessionLabel: `Fixture ${index}`,
			projectId: null,
			cwd: "/tmp/fixture",
			inputTokens: 1,
			cachedInputTokens: 0,
			outputTokens: 2,
			costUsd: 0,
			source: "fixture",
		}));
		expect(validateHistoryResult(rows, limits)).toHaveLength(1667);
		expect(() =>
			validateHistoryResult(rows, { ...limits, maxHistoryRows: 1666 }),
		).toThrow("too many rows");
		expect(() =>
			validateHistoryResult(
				[{ values: Array.from({ length: 63 }, () => 1) }],
				limits,
			),
		).toThrow("history row exceeds its bounds");
		expect(() => validateHistoryResult({ rows }, limits)).toThrow(
			"must be an array",
		);
	});

	test("rejects deeply nested JSON", () => {
		let deep: unknown = 1;
		for (let depth = 0; depth < 80; depth++) deep = { next: deep };
		expect(() => validateBoundedJson(deep)).toThrow("too deep");
	});
});
