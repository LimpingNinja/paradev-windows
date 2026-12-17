import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type {
	SubagentBackend,
	SubagentScope,
} from "../../../packages/cli/src/lib/subagents/client";
import { runSubagentsServe } from "../../../packages/cli/src/lib/subagents/serve";

const fromCli = createRequire(
	join(import.meta.dir, "../../../packages/cli/package.json"),
);
const { StdioServerTransport } = fromCli(
	"@modelcontextprotocol/sdk/server/stdio.js",
);

export async function connect(backend: SubagentBackend, scope: SubagentScope) {
	const input = new PassThrough();
	const output = new PassThrough();
	const lines = createInterface({ input: output })[Symbol.asyncIterator]();
	const serving = runSubagentsServe({
		scope,
		backend,
		transport: new StdioServerTransport(input, output),
		eofSource: input,
	});
	let sequence = 0;
	async function request(method: string, params: unknown) {
		const id = ++sequence;
		input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		const line = await lines.next();
		assert.ok(!line.done);
		const response = JSON.parse(line.value);
		assert.equal(response.id, id);
		assert.equal(response.error, undefined, JSON.stringify(response.error));
		return response.result;
	}
	const init = await request("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "fixture", version: "1" },
	});
	assert.equal(init.serverInfo.name, "paradev-subagents");
	assert.match(init.instructions, /subagents_profiles/);
	assert.match(init.instructions, /subagents_models/);
	assert.match(init.instructions, /do not poll/i);
	input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
	const { tools } = await request("tools/list", {});
	assert.deepEqual(tools.map((tool: { name: string }) => tool.name).sort(), [
		"subagents_create",
		"subagents_list",
		"subagents_models",
		"subagents_profiles",
		"subagents_read",
		"subagents_send",
		"subagents_stop",
	]);
	return {
		async call(name: string, args: object = {}) {
			const reply = await request("tools/call", { name, arguments: args });
			if (reply.isError) throw new Error(reply.content[0].text);
			return reply.structuredContent;
		},
		async close() {
			input.end();
			await serving;
			output.end();
		},
	};
}
