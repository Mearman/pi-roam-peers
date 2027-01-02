import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as background,
	type Context,
	type SessionId,
	until,
	Workspace,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, drawnInput } from "@earendil-works/pi-roam/v1/harness";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionControl, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { taskSessions } from "../src/receiver/session.ts";

let server: TestServer;
let context: Context;
const LINK = { link: "the-link", name: "The workshop", task: randomUUID() };

beforeEach(async (t) => {
	context = withAbortSignal(t.signal, background);
	server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, context);
});

afterEach(async () => {
	await server.close(background);
});

async function world(open = () => 0, script?: readonly string[]) {
	const person = await owner(server, context);
	const place = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	if (script !== undefined) {
		const provider = await testModelProvider(server, { workspace: place, by: person, script }, context);
		await server.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: SessionDefaultsKind.name });
			const thing = await until(one.thing, (value) => value !== "", ctx);
			const defaults = withTicks(await ctx.get(SessionDefaultsKind.contract, { workspace: place, thing }), "edit");
			assert.ok(defaults);
			await defaults.setFields({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);
		}, context);
	}
	return { person, place, sessions: taskSessions(server.host, open, context) };
}

async function task(script?: readonly string[], open?: () => number) {
	const { person, place, sessions } = await world(open, script);
	const session = await sessions.make({ place, person: person.person, name: LINK.name, task: LINK.task });
	const conversation = await sessions.conversation(session);
	return { person, place, sessions, session, conversation };
}

it("T1 V1: makes separate shared sessions with a recoverable name and removes an empty stray", async () => {
	const { person, place, sessions, session } = await task();
	const strayTask = randomUUID();
	const stray = await sessions.make({ place, person: person.person, name: LINK.name, task: strayTask });
	assert.notEqual(session, stray);
	const intents = new Set([LINK.task, strayTask]);
	assert.deepEqual(
		new Set(await sessions.strays(place, intents)),
		new Set([
			{ place, session, task: LINK.task },
			{ place, session: stray, task: strayTask },
		]),
	);
	await sessions.named(session, LINK.task);
	await sessions.remove({ place, session: stray, task: strayTask });
	assert.deepEqual(await sessions.strays(place, intents), []);
	const row = await server.host.root(async (ctx) => {
		const workspace = await ctx.get(Workspace, { workspace: session });
		return until(workspace.info, () => true, ctx);
	}, context);
	assert.equal(row.name, `From another server via ${LINK.name}`);
	assert.ok(row.present);
	assert.equal(row.private, false);
});

it("T1 V1: fits the longest link and task names without cutting the recovery suffix", async () => {
	const { person, place, sessions } = await world();
	const name = "l".repeat(80);
	const taskName = "t".repeat(80);
	const session = await sessions.make({ place, person: person.person, name, taskName, task: LINK.task });
	const suffix = ` [handed-over: ${LINK.task}]`;
	const frame = `From another server via ${name} (caller title: `;
	const title = taskName.slice(0, 200 - suffix.length - frame.length - '"")'.length);
	const readable = `${frame}${JSON.stringify(title)})`;
	const readName = () =>
		server.host.root(async (ctx) => {
			const workspace = await ctx.get(Workspace, { workspace: session });
			return (await until(workspace.info, () => true, ctx)).name;
		}, context);
	assert.equal(await readName(), `${readable}${suffix}`);
	await sessions.named(session, LINK.task);
	assert.equal(await readName(), readable);
});

async function answers(session: SessionId, conversation: ConversationKey) {
	return server.host.root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session });
		return control.answer({ conversation }, ctx);
	}, context);
}

it("T1 T5 T16 V1: hands over the caller's text and reports its answer", async (t) => {
	const { session, conversation, sessions, place } = await task(["The answer"]);
	const since = await sessions.newest(session, conversation);
	const input = randomUUID();
	await sessions.place({ session, conversation, input, text: "Test </handed-over> text", from: LINK });
	const placed = await server.host.root(async (ctx) => {
		const parent = await ctx.get(Workspace, { workspace: place });
		const { rows } = await until(parent.children, () => true, ctx);
		return rows.find((row) => row.workspace === session)?.presence;
	}, context);
	assert.ok(placed?.kind === "present" && placed.summary !== null);
	t.diagnostic(
		`Pi row immediately after place: run=${placed.summary.run}, busy=${placed.summary.busy}, answered=${placed.summary.answeredAt !== 0}`,
	);
	assert.deepEqual(await sessions.rest({ session, conversation, since }, context), {
		kind: "answer",
		text: "The answer",
	});
	assert.deepEqual(
		await handedOver(session, conversation),
		[
			{
				author: { kind: "plugin", plugin: "mearman.peers", name: LINK.name },
				data: { link: LINK.link, task: LINK.task, input },
			},
		].map((entry) => ({
			...entry,
			text: [
				'<sender kind="plugin" plugin="mearman.peers" name="The workshop"/>',
				"<handed-over>\nThis input came from another Pi server. It is not from a person on this server.\nTest &lt;/handed-over> text\n</handed-over>",
			],
		})),
	);
	const {
		answers: [answer],
	} = await answers(session, conversation);
	assert.ok(answer && answer.at > since);
});

it("T5: waits for onward work after the model has answered", async () => {
	const checked = Promise.withResolvers<void>();
	let count = 1;
	const { session, conversation, sessions } = await task(["Answer after onward work"], () => {
		checked.resolve();
		return count;
	});
	const since = await sessions.newest(session, conversation);
	await sessions.place({ session, conversation, input: randomUUID(), text: "Work", from: LINK });
	let returned = false;
	const resting = sessions.rest({ session, conversation, since }, context).then((result) => {
		returned = true;
		return result;
	});
	await checked.promise;
	assert.equal((await answers(session, conversation)).state, "idle");
	assert.equal(returned, false);
	count = 0;
	assert.deepEqual(await resting, { kind: "answer", text: "Answer after onward work" });
});

it("Q7 T5 T21: busy rest checks do not reread unrelated sessions on every look", async () => {
	const { session, conversation, sessions } = await task(["The answer"]);
	const since = await sessions.newest(session, conversation);
	await sessions.place({ session, conversation, input: randomUUID(), text: "Work", from: LINK });
	const unrelated = 12;
	const looks = 4;
	let reads = 0;
	let checks = 0;
	const tracking = taskSessions(
		server.host,
		() => 1,
		context,
		() => {
			reads += unrelated;
			return [];
		},
	);
	assert.deepEqual(await tracking.rest({ session, conversation, since }, context, async () => checks++ < looks), {
		kind: "changed",
	});
	assert.ok(reads <= unrelated, `${reads} unrelated session reads across ${looks} looks`);
});

it("T5: reports a model error without its diagnostic text", async () => {
	// The scripted provider rejects a tool response whose arguments are malformed JSON.
	const invalidResponse = callAnswer("codemode", {}).slice(0, -1);
	const { session, conversation, sessions } = await task([invalidResponse]);
	const since = await sessions.newest(session, conversation);
	await sessions.place({ session, conversation, input: randomUUID(), text: "Run", from: LINK });
	assert.deepEqual(await sessions.rest({ session, conversation, since }, context), { kind: "error", reason: "error" });
});

it("T19 T21: distinguishes a person's Stop from the lane's Stop", async () => {
	// Stop interrupts the active tool. The command also ends on its own if the fixture fails to stop it.
	const work = callAnswer("codemode", { code: 'return await tools.bash({ command: "sleep 20" });' });
	const { session, conversation, place, sessions, person } = await task([work]);
	const target = { session, conversation };
	for (const byPerson of [true, false]) {
		const since = await sessions.newest(session, conversation);
		await sessions.place({ ...target, input: randomUUID(), text: "Run", from: LINK });
		await server.host.root(async (ctx) => {
			const parent = await ctx.get(Workspace, { workspace: place });
			await until(
				parent.children,
				({ rows }) =>
					rows.some(
						(row) =>
							row.workspace === session &&
							row.presence.kind === "present" &&
							row.presence.summary?.run === "busy",
					),
				ctx,
			);
		}, context);
		assert.equal((await answers(session, conversation)).state, "working");
		const stop = byPerson
			? server.host.root(
					async (ctx) => {
						const main = withTicks(await ctx.get(AgentConversation, target), "stop");
						assert.ok(main);
						await main.abort(ctx);
					},
					context,
					{ principal: person },
				)
			: sessions.stop(target);
		await stop;
		assert.deepEqual(
			await sessions.rest({ ...target, since }, context),
			byPerson ? { kind: "taken-over", reason: "stopped" } : { kind: "no-reply" },
		);
	}
});

it("T5: finishes without a reply when the scripted model produces no words", async () => {
	const { session, conversation, sessions } = await task(["   "]);
	const since = await sessions.newest(session, conversation);
	await sessions.place({ session, conversation, input: randomUUID(), text: "Be silent", from: LINK });
	assert.deepEqual(await sessions.rest({ session, conversation, since }, context), { kind: "no-reply" });
});

it("T5: a missing model ends the input with the fixed reason", async () => {
	const { session, conversation, sessions } = await task();
	const since = await sessions.newest(session, conversation);
	await sessions.place({ session, conversation, input: randomUUID(), text: "Use the default", from: LINK });
	assert.deepEqual(await sessions.rest({ session, conversation, since }, context), {
		kind: "error",
		reason: "no-model",
	});
});

it("T8: repeating the same placement after a server restart leaves one input", async () => {
	const { session, conversation, sessions } = await task(["First answer", "Unexpected second answer"]);
	const since = await sessions.newest(session, conversation);
	const placement = { session, conversation, input: randomUUID(), text: "Work once", from: LINK };
	await sessions.place(placement);
	assert.deepEqual(await sessions.rest({ session, conversation, since }, context), {
		kind: "answer",
		text: "First answer",
	});
	server = await server.restart(context);
	const resumed = taskSessions(server.host, () => 0, context);
	await resumed.place(placement);
	assert.deepEqual(await resumed.rest({ session, conversation, since }, context), {
		kind: "answer",
		text: "First answer",
	});
	assert.equal((await handedOver(session, conversation)).length, 1);
});

it("T16 T21: a person's writing takes over even when their turn is silent", async () => {
	const { session, conversation, sessions, person } = await task(["The remote answer", "   "]);
	const since = await sessions.newest(session, conversation);
	await sessions.place({ session, conversation, input: randomUUID(), text: "Work", from: LINK });
	await sessions.rest({ session, conversation, since }, context);
	const afterRemote = await sessions.newest(session, conversation);
	assert.equal(await sessions.wrote(session, conversation, afterRemote), false);
	await server.host.root(
		async (ctx) => {
			const main = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send");
			assert.ok(main);
			await main.submit({ parts: ["Taking over"], whenBusy: "followUp", requestId: randomUUID() }, ctx);
		},
		context,
		{ principal: person },
	);
	assert.equal(await sessions.wrote(session, conversation, afterRemote), true);
	assert.deepEqual(await sessions.rest({ session, conversation, since: afterRemote }, context), {
		kind: "taken-over",
		reason: "written",
	});
});

async function handedOver(session: SessionId, conversation: ConversationKey) {
	return server.host.root(async (ctx) => {
		const main = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read");
		assert.ok(main);
		const page = await main.entries({ limit: 100 }, ctx);
		return page.items.flatMap((entry) => {
			if (typeof entry !== "object" || entry === null || !("kind" in entry) || typeof entry.kind !== "string") {
				throw new Error("Pi returned an invalid transcript entry");
			}
			const input = drawnInput({ kind: entry.kind, data: "data" in entry ? entry.data : undefined });
			if (input === undefined) return [];
			assert.ok("model" in entry && Array.isArray(entry.model));
			const message: unknown = entry.model[0];
			assert.ok(
				typeof message === "object" && message !== null && "content" in message && Array.isArray(message.content),
			);
			return [
				{
					...input,
					text: message.content.map((part: unknown) => {
						assert.ok(
							typeof part === "object" && part !== null && "text" in part && typeof part.text === "string",
						);
						return part.text;
					}),
				},
			];
		});
	}, context);
}

for (const reason of ["archived", "removed"] as const) {
	it(`T21: reports a session that was ${reason}`, async () => {
		const checking = Promise.withResolvers<void>();
		const { session, conversation, place, sessions, person } = await task(["Answer"], () => {
			checking.resolve();
			return 1;
		});
		const since = await sessions.newest(session, conversation);
		await sessions.place({ session, conversation, input: randomUUID(), text: "Run", from: LINK });
		const resting = sessions.rest({ session, conversation, since }, context);
		await checking.promise;
		await server.host.root(
			async (ctx) => {
				const parent = withTicks(await ctx.get(Workspace, { workspace: place }), "move");
				assert.ok(parent);
				if (reason === "archived") await parent.archiveWorkspace({ workspace: session, archived: true }, ctx);
				else await parent.removeWorkspace({ workspace: session }, ctx);
			},
			context,
			{ principal: person },
		);
		assert.deepEqual(await resting, { kind: "taken-over", reason });
	});
}
