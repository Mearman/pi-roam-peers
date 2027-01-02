// The receiver crash tests run Pi in this process and keep its folder across SIGKILL.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
	agentTool,
	type Context,
	BACKGROUND_CONTEXT as context,
	type SessionId,
	sessionOf,
	ThingId,
	until,
	Workspace,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, drawnInput } from "@earendil-works/pi-roam/v1/harness";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeThing, makeWorkspace, OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	SessionControl,
	SessionDefaultsKind,
	SessionStart,
	SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { compile } from "@earendil-works/pi-schema";
import { IncomingKind, OutgoingKind, ToolsKind } from "../src/contract.ts";
import { taskSessions } from "../src/receiver/session.ts";
import { IncomingStore } from "../src/receiver/store.ts";
import { waitForReceiver } from "./plugin-copy.ts";

const plugins = process.argv[2];
const dataDir = process.argv[3];
assert.ok(plugins);
const server = await testServer({ plugins: [plugins, TEST_MODEL_PROVIDER], dataDir }, context);
const principal = await owner(server, context);
const place = await server.host.root(async (ctx) => {
	const things = await ctx.get(Things, {});
	return things.pi({}, ctx);
}, context);

function send(value: object): void {
	assert.ok(process.send);
	process.send(value);
}

const isThing = compile(ThingId).check;
const isConversation = compile(ConversationKey).check;
const isSessionSummary = compile(SessionSummary.schema).check;
const sessions = taskSessions(server.host, () => 0, context);
const realTime = Date.now;

async function model(script: string[]): Promise<void> {
	const provider = await testModelProvider(server, { workspace: place, by: principal, script }, context);
	await server.host.root(async (ctx) => {
		const defaults = await ctx.get(OneThing, { kind: SessionDefaultsKind.name });
		const setting = await until(defaults.thing, (value) => value !== "", within("session defaults", ctx));
		const editor = withTicks(
			await ctx.get(SessionDefaultsKind.contract, { workspace: place, thing: setting }),
			"edit",
		);
		assert.ok(editor);
		await editor.setFields({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);
	}, context);
}

async function setup(useOtherPerson: boolean, followUps: boolean, holdFirst: boolean, restoreProbe: boolean) {
	const firstAnswer = holdFirst
		? callAnswer("codemode", { code: 'return await tools.bash({ command: "sleep 30" });' })
		: "First answer";
	await model(
		restoreProbe
			? [callAnswer("peers_restore_probe", {}), "No side effect"]
			: [firstAnswer, "Follow-up answer", "Another answer", "A fourth answer"],
	);
	const maker = useOtherPerson ? await person(server, { name: "Offer maker", in: [place] }, context) : principal;
	return server.host.root(async (ctx) => {
		const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(vault.thing, (value) => value !== "", within("the file vault", ctx));

		const incoming = await ctx.get(IncomingStore, {});
		const things = await ctx.get(Things, {});
		const links = [];
		for (const name of ["First peer", "Second peer"]) {
			const { thing } = await makeThing(
				things,
				IncomingKind,
				{
					workspace: place,
					name,
					input: { limits: { tasksAtOnce: 3, followUps, onward: false }, lifeDays: 5 },
					by: { kind: "person", person: principal.person },
				},
				ctx,
			);
			const { code } = await incoming.publish(
				{
					thing,
					person: maker.person,
					receiver: "Receiver",
					origins: [`http://127.0.0.1:${server.port}`],
				},
				ctx,
			);
			links.push({ thing, code });
		}
		return { links, person: maker.person };
	}, context);
}

async function transcript(session: SessionId, conversation: ConversationKey, ctx: Context) {
	return server.host.root(async (call) => {
		const reader = withTicks(await call.get(AgentConversation, { session, conversation }), "read");
		assert.ok(reader);
		const page = await reader.entries({ limit: 100 }, call);
		return page.items.flatMap((entry) => {
			assert.ok(entry !== null && typeof entry === "object" && "kind" in entry && typeof entry.kind === "string");
			const input = drawnInput({ kind: entry.kind, data: "data" in entry ? entry.data : undefined });
			return input === undefined ? [] : [{ input, model: "model" in entry ? entry.model : null }];
		});
	}, ctx);
}

async function formOutgoing(code: string) {
	const { thing } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return makeThing(
			things,
			OutgoingKind,
			{
				workspace: place,
				name: "Restore test receiver",
				input: {},
				by: { kind: "person", person: principal.person },
			},
			ctx,
		);
	}, context);
	return server.host.root(
		async (ctx) => {
			const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
			await until(vault.thing, (value) => value !== "", within("the file vault", ctx));
			const outgoing = withTicks(await ctx.get(OutgoingKind.contract, { thing, workspace: place }), "manage");
			assert.ok(outgoing);
			await outgoing.redeem({ code }, ctx);
			await until(outgoing.link, (link) => link.state === "in-use", within("the outgoing link", ctx));
			return thing;
		},
		context,
		{ principal },
	);
}

async function beginReplay(thing: ThingId): Promise<SessionId> {
	const args = JSON.stringify({ link: thing, text: "Work from the restored caller" });
	const code = `return await tools.${agentTool(ToolsKind.name, "start")}(${args});`;
	await model([callAnswer("codemode", { code }), "Done"]);
	const task = randomUUID();
	const session = await sessions.make({
		place,
		person: principal.person,
		name: "Local session",
		task,
	});
	await sessions.named(session, task);
	const conversation = await sessions.conversation(session);
	await server.host.root(
		async (ctx) => {
			const writer = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send");
			assert.ok(writer);
			await writer.submit({ parts: ["Hand the work over"], whenBusy: "followUp", requestId: "restore-replay" }, ctx);
		},
		context,
		{ principal },
	);
	return session;
}

async function command(value: unknown): Promise<unknown> {
	assert.ok(value !== null && typeof value === "object" && "op" in value);
	if (value.op === "setup")
		return setup(
			"other" in value && value.other === true,
			!("followUps" in value) || value.followUps === true,
			"holdFirst" in value && value.holdFirst === true,
			"restoreProbe" in value && value.restoreProbe === true,
		);
	if (value.op === "clock") {
		assert.ok("advance" in value && typeof value.advance === "number");
		const advance = value.advance;
		Date.now = () => realTime() + advance;
		return null;
	}
	if (value.op === "resume-session") {
		assert.ok("session" in value && typeof value.session === "string");
		const session = ids.session(value.session);
		return server.host.root(async (ctx) => {
			await ctx.get(SessionStart, { session });
			return null;
		}, context);
	}
	if (value.op === "restored-session") {
		assert.ok("session" in value && typeof value.session === "string");
		const session = ids.session(value.session);
		return server.host.root(async (ctx) => {
			const store = await ctx.get(IncomingStore, {});
			const blocked = await store.restoredSession({ session }, ctx);
			const workspace = withTicks(await ctx.get(Workspace, { workspace: session }), "present");
			assert.ok(workspace);
			const { summary } = await until(workspace.activity, () => true, ctx);
			assert.ok(isSessionSummary(summary));
			return { blocked, run: summary.run };
		}, context);
	}
	if (value.op === "strays") {
		assert.ok("task" in value && typeof value.task === "string");
		return (await sessions.strays(place, new Set([value.task]))).map(({ session }) => session);
	}
	if (value.op === "local-session-input" || value.op === "helper-session-input") {
		const root = "root" in value && typeof value.root === "string" ? ids.session(value.root) : undefined;
		const session = await server.host.root(async (ctx) => {
			if ("session" in value && typeof value.session === "string") return ids.session(value.session);
			assert.ok("name" in value && typeof value.name === "string");
			const things = await ctx.get(Things, {});
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: place,
					name: value.name,
					input: { shared: true },
					by: root === undefined ? { kind: "person", person: principal.person } : { kind: "agent", session: root },
				},
				ctx,
			);
			return sessionOf(made.workspace);
		}, context);
		const conversation = await sessions.conversation(session);
		if (root !== undefined) {
			await server.host.root(async (ctx) => {
				const control = await ctx.get(SessionControl, { session });
				await control.send(
					{
						conversation,
						text: "Helper work",
						requestId: "helper-work",
						author: { kind: "agent", session: root, name: "Parent task" },
					},
					ctx,
				);
				if ("recordReach" in value && value.recordReach === true) {
					const store = await ctx.get(IncomingStore, {});
					await store.rememberReaches([{ session, roots: [root], unknown: false }], ctx);
				}
			}, context);
			return session;
		}
		await server.host.root(
			async (ctx) => {
				const main = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send");
				assert.ok(main);
				await main.submit({ parts: ["Local work"], whenBusy: "followUp", requestId: "local-work" }, ctx);
			},
			context,
			{ principal },
		);
		await server.host.root(async (ctx) => {
			const main = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read");
			assert.ok(main);
			assert.equal((await main.entries({ limit: 1 }, ctx)).items.length, 1);
		}, context);
		return session;
	}
	if (value.op === "sessions") {
		return server.host.root(async (ctx) => {
			const parent = await ctx.get(Workspace, { workspace: place });
			const { rows } = await until(parent.children, () => true, ctx);
			return rows.filter(({ kind }) => kind === SessionWorkspace.name).map(({ workspace }) => workspace);
		}, context);
	}
	if (value.op === "form-outgoing") {
		assert.ok("code" in value && typeof value.code === "string");
		return formOutgoing(value.code);
	}
	if (value.op === "replay-answer") {
		assert.ok("session" in value && typeof value.session === "string");
		const session = ids.session(value.session);
		const conversation = await sessions.conversation(session);
		return server.host.root(async (ctx) => {
			const reader = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read");
			assert.ok(reader);
			return (await reader.entries({ limit: 100 }, ctx)).items;
		}, context);
	}
	if (value.op === "begin-replay" || value.op === "closed-tasks") {
		assert.ok("thing" in value && isThing(value.thing));
		const { thing } = value;
		if (value.op === "begin-replay") return beginReplay(thing);
		return server.host.root(
			async (ctx) => {
				const incoming = withTicks(await ctx.get(IncomingKind.contract, { thing, workspace: place }), "read");
				assert.ok(incoming);
				await until(
					incoming.link,
					(link) => link.state === "ended",
					within("the closing reached the receiver", ctx),
				);
				return (await until(incoming.tasks, () => true, ctx)).rows;
			},
			context,
			{ principal },
		);
	}

	assert.ok("thing" in value && isThing(value.thing) && "task" in value && typeof value.task === "string");
	const key = { thing: value.thing, task: value.task };
	if (value.op === "revoke-person") {
		assert.ok("person" in value && typeof value.person === "string");
		const member = ids.person(value.person);
		await server.host.root(async (ctx) => {
			const share = withTicks(await ctx.get(Workspace, { workspace: place }), "share");
			assert.ok(share);
			await share.unsetRole({ party: { kind: "person", person: member } }, ctx);
		}, context);
		return null;
	}
	const row = await server.host.root(async (ctx) => (await ctx.get(IncomingStore, {})).laneRow(key, ctx), context);
	if (value.op === "task-state") return row?.metadata ?? null;
	assert.ok(row?.metadata.kind === "task" && row.metadata.session.phase === "made");
	const { id, conversation } = row.metadata.session;
	assert.ok(isConversation(conversation));
	const session = ids.session(id);
	if (value.op === "wait-working") {
		const wait = withAbortSignal(AbortSignal.timeout(18_000), context);
		return server.host.root(async (ctx) => {
			const parent = await ctx.get(Workspace, { workspace: place });
			await until(
				parent.children,
				({ rows }) =>
					rows.some(
						({ workspace, presence }) =>
							workspace === session && presence.kind === "present" && presence.summary?.run === "busy",
					),
				ctx,
			);
			const control = await ctx.get(SessionControl, { session });
			return (await control.answer({ conversation }, ctx)).state;
		}, wait);
	}
	if (value.op === "inspect") {
		const name = await server.host.root(async (ctx) => {
			const workspace = await ctx.get(Workspace, { workspace: session });
			return (await until(workspace.info, () => true, ctx)).name;
		}, context);
		return { session, name, inputs: await transcript(session, conversation, context) };
	}
	if (value.op === "delivery") {
		assert.ok("input" in value && typeof value.input === "string");
		const input = value.input;
		return server.host.root(async (ctx) => {
			const store = await ctx.get(IncomingStore, {});
			const wanted = { ...key, input, delivery: "test-notice" };
			const held = await store.take(wanted, ctx);
			if (held) await store.releaseDelivery(wanted, ctx);
			return held;
		}, context);
	}
	await server.host.root(
		async (ctx) => {
			if (value.op === "remove") {
				const parent = withTicks(await ctx.get(Workspace, { workspace: place }), "move");
				assert.ok(parent);
				await parent.removeWorkspace({ workspace: session }, ctx);
			} else {
				assert.equal(value.op, "write");
				const control = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send");
				assert.ok(control);
				await control.submit({ parts: ["Local takeover"], whenBusy: "followUp", requestId: "local-input" }, ctx);
			}
		},
		context,
		{ principal },
	);
	return null;
}

const runtime = (await server.host.registry(ServerRuntime, context)).value;
const runner = await runtime.runner(context);
function crash(): void {
	assert.ok(runner);
	// Pi forks each worker in its own process group. Only terminate the children of this fixture's runner.
	for (const pid of runner.pids()) {
		try {
			process.kill(pid, "SIGKILL");
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
		}
	}
	process.kill(process.pid, "SIGKILL");
}
process.on("peers-test-crash", crash);

process.on("message", (value: unknown) => {
	if (value === "crash") {
		crash();
	} else if (value === "close") {
		void server.close(context).then(() => process.disconnect());
	} else if (value !== null && typeof value === "object" && "id" in value) {
		void command(value).then(
			(result) => send({ id: value.id, result }),
			(error: unknown) => send({ id: value.id, error: error instanceof Error ? error.stack : String(error) }),
		);
	}
});
if (process.env.PEERS_TEST_RESTORE_PAUSE !== "true") {
	await waitForReceiver(server, context);
}
send({ port: server.port, dataDir: server.dataDir });
