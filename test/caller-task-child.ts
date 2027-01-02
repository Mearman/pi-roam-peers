import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context, ThingId, until, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { owner, TEST_MODEL_PROVIDER, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { compile } from "@earendil-works/pi-schema";
import { OutgoingStore } from "../src/caller/store.ts";
import { OutgoingKind } from "../src/contract.ts";
import { peersPlugin } from "../src/plugin.ts";

const [dataDir, plugin, thing, workspace, task, cut] = process.argv.slice(2);
assert.ok(dataDir && plugin && task && compile(ThingId).check(thing) && compile(WorkspaceId).check(workspace));
if (cut === "before-wire") {
	const fetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (typeof input !== "string" || !input.endsWith("/x/mearman.peers/v1")) return fetch(input, init);
		const signal = init?.signal;
		assert.ok(signal);
		signal.throwIfAborted();
		const { promise, reject } = Promise.withResolvers<Response>();
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		return promise;
	};
}
const plugins = cut === "delivery" ? [plugin, TEST_MODEL_PROVIDER] : [plugin];
const server = await testServer({ dataDir, plugins }, context);
const runtime = (await server.host.registry(ServerRuntime, context)).value;
const commit = runtime.store.commit.bind(runtime.store);
const table = (name: string) => `${OutgoingStore.name}:${peersPlugin.id(name)}`;

let armed = cut !== "reply";
if (cut === "ask" || cut === "page" || cut === "reply") {
	const boundary = table(cut === "ask" ? "outgoing-inputs" : cut === "page" ? "outgoing-reports" : "outgoing-links");
	assert.ok(runtime.store.tables.has(boundary));
	runtime.store.commit = async (writes, fence, call) => {
		let crossed = false;
		const result = await commit(
			writes.map((write) => ({
				order: write.order,
				async apply(step) {
					const staged = await write.apply(step);
					crossed ||=
						armed &&
						staged.some((entry) => entry.kind === "put" && entry.table === boundary && entry.row.thing === thing);
					return staged;
				},
			})),
			fence,
			call,
		);
		if (crossed) process.kill(process.pid, "SIGKILL");
		return result;
	};
}

const principal = await owner(server, context);
assert.ok(process.send);
process.on("message", async (command: unknown) => {
	try {
		if (command === "arm") {
			armed = true;
			process.send?.({ reply: "armed" });
			return;
		}
		if (command === "exit") {
			assert.deepEqual(server.errors, []);
			await server.close(context);
			process.disconnect();
			return;
		}
		const reply = await server.host.root(
			async (ctx) => {
				const link = await ctx.get(OutgoingKind.contract, { thing, workspace });
				if (command === "start") {
					assert.ok(link.start);
					return link.start({ task, text: "Crash-safe work" }, ctx);
				}
				if (command === "stop") {
					assert.ok(link.stop);
					return link.stop({ task }, ctx);
				}
				if (
					typeof command === "object" &&
					command !== null &&
					"input" in command &&
					typeof command.input === "string"
				) {
					assert.ok(link.send);
					return link.send({ task, input: command.input, text: "Crash-safe follow-up" }, ctx);
				}
				if (command === "running" || command === "answered" || command === "stopping" || command === "stopped") {
					assert.ok(link.tasks);
					await until(
						link.tasks,
						(tasks) => tasks.rows.some((row) => row.task === task && row.state === command),
						within(command, ctx),
					);
					return command;
				}
				assert.fail("Unknown caller test command");
			},
			context,
			{ principal },
		);
		process.send?.({ reply });
	} catch (error) {
		process.send?.({ error: String(error) });
	}
});
process.send("ready");
