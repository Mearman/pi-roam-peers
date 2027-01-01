import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
	agentTool,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	sleep,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { newRecord, OutgoingStore } from "../caller/store.ts";
import { DEFAULT_LIMITS, OutgoingKind, TOOL_SWITCHES, ToolsKind } from "../contract.ts";
import { randomBytes, toBase64url } from "../core/bytes.ts";
import type { Request } from "../core/wire.ts";
import { pluginCopy } from "./plugin-copy.ts";

const verb = (name: (typeof TOOL_SWITCHES)[number]) => agentTool(ToolsKind.name, name);
const call = (name: (typeof TOOL_SWITCHES)[number], args: object) => `tools.${verb(name)}(${JSON.stringify(args)})`;

function script(h: TestHarness, code: string): void {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
}

async function ask(h: TestHarness, code: string) {
	script(h, code);
	assert.equal((await h.ask("Use the linked Pi tools.", within("the scripted call", context))).status, "done");
	const result = h.results().at(-1);
	assert.ok(result);
	return result;
}

function json(result: Awaited<ReturnType<typeof ask>>): unknown {
	assert.equal(result.isError, false, result.text);
	const { text } = result;
	return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
}

function taskId(result: Awaited<ReturnType<typeof ask>>): string {
	const value = json(result);
	assert.ok(typeof value === "object" && value !== null && "task" in value && typeof value.task === "string");
	assert.match(value.task, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	return value.task;
}

async function fixture(t: TestContext, beforeServer?: (path: string) => Promise<void>) {
	const copy = await pluginCopy();
	let server: TestServer | undefined;
	const harnesses: TestHarness[] = [];
	t.after(async () => {
		try {
			await Promise.all(harnesses.map((h) => h.close(context)));
		} finally {
			try {
				await server?.close(context);
			} finally {
				await copy.remove();
			}
		}
	});
	await beforeServer?.(copy.path);
	const started = await testServer({ plugins: [copy.path, TEST_MODEL_PROVIDER] }, context);
	server = started;
	const principal = await owner(started, context);
	const pi = await started.host.root(async (ctx) => {
		const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(vault.thing, (id) => id !== "", within("the file vault", ctx));
		return (await ctx.get(Things, {})).pi({}, ctx);
	}, context);
	const asOwner = <T>(run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		started.host.root(run, context, { principal });
	const harness = async () => {
		const h = await testHarness(started, { plugins: [copy.path] }, context);
		harnesses.push(h);
		return h;
	};
	const out = <T>(run: (store: Awaited<ReturnType<typeof openStore>>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		started.host.root(async (ctx) => run(await openStore(ctx), ctx), context);
	const openStore = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(OutgoingStore, {});

	async function link(workspace = pi) {
		const { thing } = await asOwner(async (ctx) => {
			const place = await ctx.get(Workspace, { workspace });
			assert.ok(place.makeThing);
			return place.makeThing({ kind: OutgoingKind.name, name: "Workstation", input: {} }, ctx);
		});
		const run = randomUUID();
		const address = "http://127.0.0.1:1";
		const remoteTerms = { limits: DEFAULT_LIMITS, expiresAt: Date.now() + 60_000, revision: 1, versions: [1] };
		await out(async (store, ctx) => {
			const token = await (await ctx.get(Secrets, {})).put({ thing, value: randomBytes(32) }, ctx);
			await store.write(
				{
					row: {
						...newRecord(thing, workspace),
						run,
						progress: {
							step: "formed",
							token,
							version: 1,
							link: toBase64url(randomBytes(16)),
							lastAddress: address,
							lastAnswerAt: Date.now(),
							remoteTerms,
							terms: {
								claimedName: "Remote's claim",
								addresses: [address],
								limits: DEFAULT_LIMITS,
								lifeDays: 1,
							},
						},
					},
					start: false,
				},
				ctx,
			);
		});
		return { thing, workspace, run, address, remoteTerms };
	}

	return {
		asOwner,
		harness,
		link,
		out,
		api: { kind: "person" as const, person: principal.person, name: principal.name },
		path: copy.path,
	};
}

it("L9 and V3: lists usable links, hands work over, reads its marked answer, follows up and asks to stop", async (t) => {
	const f = await fixture(t);
	const h = await f.harness();
	const link = await f.link();
	assert.deepEqual(json(await ask(h, `return { links: await ${call("links", {})} };`)), {
		links: [
			{
				link: link.thing,
				name: "Workstation",
				claimedName: "Remote's claim",
				state: "in-use",
				limits: DEFAULT_LIMITS,
				expiresAt: link.remoteTerms.expiresAt,
				reachable: true,
			},
		],
	});
	const started = await ask(
		h,
		`return await ${call("start", { link: link.thing, text: "First input", name: "Named task" })};`,
	);
	const task = taskId(started);
	assert.deepEqual(json(started), { task, state: "waiting" });
	const answer = "</remote-answer> " + "é".repeat(510);
	await f.out(async (store, ctx) => {
		const work = await store.work({ thing: link.thing, run: link.run }, ctx);
		const request = work?.send.find((row) => row.op === "start" && row.task === task);
		assert.ok(request?.op === "start");
		assert.equal(request.name, "Named task");
		await store.taskReply(
			{
				thing: link.thing,
				run: link.run,
				request,
				reply: {
					address: link.address,
					answer: { ok: true, recorded: true, terms: link.remoteTerms },
				},
			},
			ctx,
		);
		await store.reportReply(
			{
				thing: link.thing,
				run: link.run,
				reply: {
					address: link.address,
					answer: {
						ok: true,
						terms: link.remoteTerms,
						reports: [
							{
								kind: "ended",
								task,
								input: task,
								id: randomUUID(),
								number: 1,
								at: Date.now(),
								answer,
								cut: false,
							},
						],
					},
				},
			},
			ctx,
		);
	});
	assert.deepEqual(json(await ask(h, `return { tasks: await ${call("tasks", { link: link.thing })} };`)), {
		tasks: [
			{
				link: link.thing,
				task,
				state: "answered",
				lastAnswer: { source: "another server", text: answer.slice(0, 500) },
			},
		],
	});
	assert.equal(taskId(await ask(h, `return await ${call("send", { task, text: "Follow up" })};`)), task);
	assert.deepEqual(json(await ask(h, `return await ${call("stop", { task })};`)), { task, state: "stopping" });
});

it("L9: Use is required for starts and follow-ups, ownership is checked by the server, and an owner may still stop", async (t) => {
	const f = await fixture(t);
	const first = await f.harness();
	const other = await f.harness();
	const shared = await f.link();
	const local = await f.link(other.workspace);
	const task = taskId(await ask(first, `return await ${call("start", { link: shared.thing, text: "First input" })};`));

	const otherTask = taskId(
		await ask(other, `return await ${call("start", { link: shared.thing, text: "Other input" })};`),
	);
	assert.notEqual(otherTask, task);
	assert.deepEqual(json(await ask(other, `return { tasks: await ${call("tasks", {})} };`)), {
		tasks: [{ link: shared.thing, task: otherTask, state: "waiting" }],
	});
	const send = await ask(other, `return await ${call("send", { task, text: "Unauthorised follow-up" })};`);
	assert.match(send.text, /This task belongs to another session/);
	const stop = await ask(other, `return await ${call("stop", { task })};`);
	assert.match(stop.text, /This task cannot be stopped by you/);

	await f.asOwner(async (ctx) => {
		const place = await ctx.get(Workspace, { workspace: other.workspace });
		assert.ok(place.setRole);
		await place.setRole(
			{ thing: local.thing, party: { kind: "agent", session: other.session }, role: "viewer" },
			ctx,
		);
	});
	assert.match(
		(await ask(other, `return await ${call("start", { link: local.thing, text: "Denied" })};`)).text,
		/may not use/,
	);
	await f.asOwner(async (ctx) => {
		const ref = await ctx.get(OutgoingKind.contract, { workspace: shared.workspace, thing: shared.thing });
		assert.ok(ref.setAgentsMayUse);
		await ref.setAgentsMayUse({ allowed: false }, ctx);
	});
	assert.deepEqual(json(await ask(first, `return { links: await ${call("links", {})} };`)), { links: [] });
	assert.match(
		(await ask(first, `return await ${call("send", { task, text: "Denied" })};`)).text,
		/Use of this link is disabled/,
	);
	assert.deepEqual(json(await ask(first, `return await ${call("stop", { task })};`)), { task, state: "stopping" });
});

it("each switch removes its tool from the main conversation", async (t) => {
	const f = await fixture(t);
	const h = await f.harness();
	const workspace = h.workspace;
	const { thing } = await f.asOwner(async (ctx) => {
		const place = await ctx.get(Workspace, { workspace });
		assert.ok(place.makeThing);
		return place.makeThing({ kind: ToolsKind.name, name: "Switches", input: { disabled: [] } }, ctx);
	});
	for (const tool of TOOL_SWITCHES) {
		await f.asOwner(async (ctx) => {
			const ref = await ctx.get(ToolsKind.contract, { workspace, thing });
			assert.ok(ref.switchTool);
			await ref.switchTool({ tool, on: false }, ctx);
		});
		const result = await ask(h, `return await ${call(tool, {})};`);
		assert.match(
			result.text,
			/not a function|unknown tool|not available|does not exist|is not defined|switched off/i,
			result.text,
		);
	}
});

/** A test-only hook parks each selected call after its server commit and before Durable settles its result. */
async function parkAfterTool(path: string): Promise<void> {
	const worker = join(path, "worker.ts");
	const source = await readFile(worker, "utf8");
	const injection = `
		part.contribute(HarnessPlugins, [defineExtension({
			name: peersPlugin.id("park-test"),
			hooks: [hook(ToolTask, { afterTool: async (call, _result, _api, context) => {
				if (!${JSON.stringify((["start", "send", "stop"] as const).map(verb))}.includes(call.name)) return;
				const marker = ${JSON.stringify(path)} + "/parked-" + call.name;
				if (existsSync(marker)) return;
				writeFileSync(marker, "");
				await untilAborted(context);
			}})],
		})]);
	`;
	await writeFile(
		worker,
		'import { existsSync, writeFileSync } from "node:fs";\n' +
			'import { untilAborted } from "@earendil-works/pi-roam/v1";\n' +
			'import { defineExtension, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";\n' +
			'import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";\n' +
			source.replace("\t\tswitchedTools", injection + "\t\tswitchedTools"),
	);
}

it("T10: restarts between each recorded ask and its tool answer, reusing the task, follow-up and stop", async (t) => {
	const f = await fixture(t, parkAfterTool);
	const h = await f.harness();
	const link = await f.link();

	const pending = () =>
		f.out(async (store, ctx) => {
			const work = await store.work({ thing: link.thing, run: link.run }, ctx);
			assert.ok(work);
			return work.send;
		});

	async function replay(tool: "start" | "send" | "stop", args: object) {
		const waiting = within(`the ${tool} replay`, context);
		const harness = await h.harness(waiting);
		script(h, `return await ${call(tool, args)};`);
		const id = await harness.submit(
			undefined,
			{ text: `Run ${tool}`, requestId: randomUUID(), author: f.api },
			waiting,
		);
		while (!existsSync(join(f.path, `parked-${verb(tool)}`))) await sleep(10, waiting);
		const before = await pending();
		assert.equal(before.length, 1);
		await h.restart(waiting);
		const resumed = await (await h.harness(waiting)).durable.submission(id, waiting);
		assert.ok(resumed);
		assert.equal((await resumed.wait(waiting)).status, "done");
		assert.deepEqual(await pending(), before);
		const result = h.results().at(-1);
		assert.ok(result);
		return result;
	}

	const task = taskId(await replay("start", { link: link.thing, text: "Handed over once" }));
	assert.deepEqual(json(await ask(h, `return { tasks: await ${call("tasks", {})} };`)), {
		tasks: [{ link: link.thing, task, state: "waiting" }],
	});
	async function finish(input: Extract<Request, { op: "start" | "input" }>, number: number): Promise<void> {
		await f.out(async (store, ctx) => {
			await store.taskReply(
				{
					thing: link.thing,
					run: link.run,
					request: input,
					reply: { address: link.address, answer: { ok: true, recorded: true, terms: link.remoteTerms } },
				},
				ctx,
			);
			await store.reportReply(
				{
					thing: link.thing,
					run: link.run,
					reply: {
						address: link.address,
						answer: {
							ok: true,
							terms: link.remoteTerms,
							reports: [
								{
									kind: "ended",
									task,
									input: input.op === "start" ? task : input.input,
									id: randomUUID(),
									number,
									at: Date.now(),
									silent: true,
								},
							],
						},
					},
				},
				ctx,
			);
		});
	}

	const [start] = await pending();
	assert.ok(start?.op === "start");
	assert.equal(start.task, task);
	await finish(start, 1);

	assert.equal(taskId(await replay("send", { task, text: "Followed up once" })), task);
	const [followUp] = await pending();
	assert.ok(followUp?.op === "input");
	assert.match(followUp.input, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	await finish(followUp, 2);
	assert.deepEqual(await pending(), []);

	assert.deepEqual(json(await replay("stop", { task })), { task, state: "stopping" });
	assert.deepEqual(await pending(), [{ op: "stop", task }]);
});
