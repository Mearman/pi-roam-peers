import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	sessionOf,
	sleep,
	type ThingId,
	until,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MessagesKind } from "@earendil-works/pi-roam/v1/agent-to-agent";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { drawnInput, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { setSessionInbox } from "@earendil-works/pi-roam/v1/server/agent-to-agent";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	AgentConversation,
	SessionControl,
	SessionDefaultsKind,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { newRecord, OutgoingStore } from "../src/caller/store.ts";
import { IncomingKind, OutgoingKind, PeerReport, PeerReportReceipt } from "../src/contract.ts";
import { randomBytes, toBase64url } from "../src/core/bytes.ts";
import { DEFAULT_LIMITS, TEXT_MAX_BYTES, WAIT_MAX_MS } from "../src/core/limits.ts";
import { openRequest, sealAnswer } from "../src/core/seal.ts";
import { type Answer, type Report, type Request, readRequest, type Terms } from "../src/core/wire.ts";
import { taskSessions } from "../src/receiver/session.ts";
import { IncomingStore } from "../src/receiver/store.ts";
import { pluginCopy } from "./plugin-copy.ts";

const terms = { limits: DEFAULT_LIMITS, expiresAt: Date.now() + 600_000, revision: 1, versions: [1] };

async function untilFound<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const ctx = within("the caller task transition", context);
	for (;;) {
		const value = await read();
		if (value !== undefined) return value;
		await sleep(10, ctx);
	}
}

type Call = {
	request: Request;
	answer: (fields: object, withTerms?: Terms) => void;
	lose: () => void;
	forge: () => void;
};

async function scriptedReceiver(t: TestContext) {
	const key = randomBytes(32);
	const link = randomBytes(16);
	const calls: Call[] = [];
	const seen: Request[] = [];
	const http = createServer(async (req, res) => {
		const chunks: Uint8Array[] = [];
		for await (const chunk of req) chunks.push(chunk);
		const raw: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		const { value, salt } = openRequest(key, raw);
		const request = readRequest(value);
		seen.push(request);
		calls.push({
			request,
			answer: (fields, withTerms = terms) =>
				res.end(JSON.stringify(sealAnswer(key, link, salt, { ...fields, terms: withTerms }))),
			lose: () => res.destroy(),
			forge: () => res.end('{"ok":true,"recorded":true}'),
		});
	});
	await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		http.closeAllConnections();
		http.close();
	});
	const at = http.address();
	assert.ok(at && typeof at !== "string");
	return {
		key,
		link: toBase64url(link),
		address: `http://127.0.0.1:${at.port}`,
		seen,
		take: (op: Request["op"]) =>
			untilFound(() => {
				const index = calls.findIndex(({ request }) => request.op === op);
				return index < 0 ? undefined : calls.splice(index, 1)[0];
			}),
	};
}

type Peer = Awaited<ReturnType<typeof scriptedReceiver>>;

function asOwner<T>(server: TestServer, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return owner(server, context).then((principal) => server.host.root(run, context, { principal }));
}

async function seed(
	server: TestServer,
	peer: Peer,
	place?: WorkspaceId,
): Promise<{ thing: ThingId; workspace: WorkspaceId }> {
	const workspace = await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(thing, (id) => id !== "", within("the server's file vault", ctx));
		return place ?? (await (await ctx.get(Things, {})).pi({}, ctx));
	}, context);
	const { thing } = await asOwner(server, async (ctx) => {
		const place = await ctx.get(Workspace, { workspace });
		assert.ok(place.makeThing);
		return place.makeThing({ kind: OutgoingKind.name, name: "Peer", input: {} }, ctx);
	});
	await server.host.root(async (ctx) => {
		const token = await (await ctx.get(Secrets, {})).put({ thing, value: peer.key }, ctx);
		const store = await ctx.get(OutgoingStore, {});
		await store.write(
			{
				row: {
					...newRecord(thing, workspace),
					run: randomUUID(),
					progress: {
						step: "formed",
						token,
						version: 1,
						link: peer.link,
						lastAddress: peer.address,
						lastAnswerAt: Date.now(),
						remoteTerms: terms,
						terms: { claimedName: "Peer", addresses: [peer.address], limits: DEFAULT_LIMITS, lifeDays: 30 },
					},
				},
				start: false,
			},
			ctx,
		);
	}, context);
	return { thing, workspace };
}

async function caller(t: TestContext, peer: Peer) {
	const copy = await pluginCopy();
	let server = await testServer({ plugins: [copy.path] }, context);
	t.after(async () => {
		await server.close(context);
		await copy.remove();
	});
	const target = await seed(server, peer);
	return {
		read: () =>
			server.host.root(
				async (ctx) => (await ctx.get(OutgoingStore, {})).read({ thing: target.thing }, ctx),
				context,
			),
		start: (task: string, text = "Run a task") =>
			asOwner(server, async (ctx) => {
				const { start } = await ctx.get(OutgoingKind.contract, target);
				assert.ok(start);
				return start({ task, text }, ctx);
			}),
		input: (task: string, input: string) =>
			asOwner(server, async (ctx) => {
				const { send } = await ctx.get(OutgoingKind.contract, target);
				assert.ok(send);
				return send({ task, input, text: "Follow up" }, ctx);
			}),
		stop: (task: string) =>
			asOwner(server, async (ctx) => {
				const { stop } = await ctx.get(OutgoingKind.contract, target);
				assert.ok(stop);
				return stop({ task }, ctx);
			}),
		state: async (task: string, state: string) => {
			try {
				return await asOwner(server, async (ctx) => {
					const ref = await ctx.get(OutgoingKind.contract, target);
					assert.ok(ref.tasks);
					return until(
						ref.tasks,
						(tasks) => tasks.rows.some((row) => row.task === task && row.state === state),
						withAbortSignal(AbortSignal.timeout(15_000), ctx),
					);
				});
			} catch (error) {
				const status = await server.host.root(async (ctx) => {
					const store = await ctx.get(OutgoingStore, {});
					const row = await store.read({ thing: target.thing }, ctx);
					return row?.progress.step;
				}, context);
				throw new Error(
					`Task did not reach ${state}; link state ${status}; server errors ${inspect(server.errors, { depth: 5 })}`,
					{ cause: error },
				);
			}
		},
		async restart() {
			server = await server.restart(context);
		},
		get errors() {
			return server.errors;
		},
	};
}

it("V1, V4 and T20: reads both sides of a task and stops it at the receiver", async (t) => {
	const copy = await pluginCopy();
	const server = await testServer({ plugins: [copy.path, TEST_MODEL_PROVIDER] }, context);
	t.after(async () => {
		await server.close(context);
		await copy.remove();
	});
	const principal = await owner(server, context);
	const workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(
		server,
		{ workspace, by: principal, script: ["First answer", "Follow-up answer"] },
		context,
	);
	await asOwner(server, async (ctx) => {
		const defaults = await ctx.get(OneThing, { kind: SessionDefaultsKind.name });
		const setting = await until(defaults.thing, (thing) => thing !== "", within("session defaults", ctx));
		const editor = withTicks(await ctx.get(SessionDefaultsKind.contract, { workspace, thing: setting }), "edit");
		assert.ok(editor);
		await editor.setFields({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);
		const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(vault.thing, (thing) => thing !== "", within("the file vault", ctx));

		const place = await ctx.get(Workspace, { workspace });
		assert.ok(place.makeThing);
		const { thing: incoming } = await place.makeThing(
			{ kind: IncomingKind.name, name: "Receiver", input: { limits: DEFAULT_LIMITS, lifeDays: 5 } },
			ctx,
		);
		const { thing } = await place.makeThing({ kind: OutgoingKind.name, name: "Caller", input: {} }, ctx);
		const receiver = await ctx.get(IncomingKind.contract, { workspace, thing: incoming });
		const caller = await ctx.get(OutgoingKind.contract, { workspace, thing });
		assert.ok(
			receiver.offer &&
				receiver.stop &&
				receiver.tasks &&
				receiver.taskDetails &&
				caller.redeem &&
				caller.link &&
				caller.start &&
				caller.send &&
				caller.tasks &&
				caller.taskDetails,
		);
		const { code } = await receiver.offer({}, ctx);
		await caller.redeem({ code }, ctx);
		await until(caller.link, (link) => link.state === "in-use", within("the formed link", ctx));

		const task = randomUUID();
		assert.deepEqual(await caller.start({ task, name: "History", text: "First input" }, ctx), {
			task,
			state: "waiting",
		});
		await until(
			caller.tasks,
			({ rows }) => rows.some((row) => row.task === task && row.state === "answered"),
			within("the first answer", ctx),
		);
		const store = await ctx.get(OutgoingStore, {});
		const afterStart = (await store.read({ thing }, ctx))?.after;
		assert.ok(afterStart);

		await caller.send({ task, input: randomUUID(), text: "Follow-up input" }, ctx);
		const afterFollowUp = await untilFound(async () => {
			const after = (await store.read({ thing }, ctx))?.after;
			return after !== undefined && after.number > afterStart.number ? after : undefined;
		});
		assert.equal(afterFollowUp.number, afterStart.number + 1);
		const incomingTasks = await until(
			receiver.tasks,
			({ rows }) => rows.some((row) => row.task === task && row.state === "answered"),
			within("the receiver task", ctx),
		);
		const received = incomingTasks.rows.find((row) => row.task === task);
		assert.ok(received?.session);
		assert.ok(received.askedAt > 0);
		for (const details of [await caller.taskDetails({ task }, ctx), await receiver.taskDetails({ task }, ctx)]) {
			assert.equal(details?.name, "History");
			assert.equal(details.first.text, "First input");
			assert.equal(details.lastAnswer?.answer, "Follow-up answer");
			assert.equal(details.followUps[0]?.text, "Follow-up input");
		}
		await receiver.stop({ task }, ctx);
		const stopped = await until(
			caller.tasks,
			({ rows }) => rows.some((row) => row.task === task && row.state === "stopped"),
			within("the confirmed stop", ctx),
		);
		assert.equal(stopped.rows.find((row) => row.task === task)?.stoppedBy, "receiver");
		assert.deepEqual(server.errors, []);
	});
});

it("C1 C2 C3 L6 T19: onward work follows session ancestry, sticky expiry and stops", async (t) => {
	const peer = await scriptedReceiver(t);
	const copy = await pluginCopy();
	const server = await testServer({ plugins: [copy.path, TEST_MODEL_PROVIDER] }, context);
	t.after(async () => {
		await server.close(context);
		await copy.remove();
	});
	const principal = await owner(server, context);
	const workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(server, { workspace, by: principal, script: ["Answer"] }, context);
	const target = await seed(server, peer, workspace);
	const parent = randomUUID();
	const { incoming, outgoing, network } = await asOwner(server, async (ctx) => {
		const defaults = await ctx.get(OneThing, { kind: SessionDefaultsKind.name });
		const setting = await until(defaults.thing, (thing) => thing !== "", within("session defaults", ctx));
		const editor = withTicks(await ctx.get(SessionDefaultsKind.contract, { workspace, thing: setting }), "edit");
		assert.ok(editor);
		await editor.setFields({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);

		const place = await ctx.get(Workspace, { workspace });
		assert.ok(place.makeThing);
		const { thing: incoming } = await place.makeThing(
			{ kind: IncomingKind.name, name: "Incoming work", input: { limits: DEFAULT_LIMITS, lifeDays: 5 } },
			ctx,
		);
		const { thing: outgoing } = await place.makeThing(
			{ kind: OutgoingKind.name, name: "Parent caller", input: {} },
			ctx,
		);
		const messages = await ctx.get(OneThing, { kind: MessagesKind.name });
		const network = await until(messages.thing, (thing) => thing !== "", within("agent-to-agent network", ctx));
		const receiver = await ctx.get(IncomingKind.contract, { workspace, thing: incoming });
		const caller = await ctx.get(OutgoingKind.contract, { workspace, thing: outgoing });
		assert.ok(receiver.offer && caller.redeem && caller.link && caller.start && caller.tasks);
		const { code } = await receiver.offer({}, ctx);
		await caller.redeem({ code }, ctx);
		await until(caller.link, (link) => link.state === "in-use", within("the formed parent link", ctx));
		await caller.start({ task: parent, text: "Parent work" }, ctx);
		await until(
			caller.tasks,
			({ rows }) => rows.some((row) => row.task === parent && row.state === "answered"),
			within("parent answer", ctx),
		);
		return { incoming, outgoing, network };
	});
	const [source, helper, grandchild, existing, existingRecipient, writer, targetOfRemovedWriter] =
		await server.host.root(async (ctx) => {
			const store = await ctx.get(IncomingStore, {});
			const row = await store.laneRow({ thing: incoming, task: parent }, ctx);
			assert.ok(row?.metadata.kind === "task" && row.metadata.session.phase === "made");
			const things = await ctx.get(Things, {});
			const make = async (name: string, maker?: ReturnType<typeof sessionOf>) =>
				sessionOf(
					(
						await makeWorkspace(
							things,
							SessionWorkspace,
							{
								workspace,
								name,
								input: { shared: true },
								by:
									maker === undefined
										? { kind: "person", person: principal.person }
										: { kind: "agent", session: maker },
							},
							ctx,
						)
					).workspace,
				);
			const helper = await make("First helper", ids.session(row.metadata.session.id));
			const grandchild = await make("Second helper", helper);
			const existing = await make("Existing session");
			const existingRecipient = await make("Recipient of the existing session");
			const writer = await make("Writer to be removed");
			const targetOfRemovedWriter = await make("Target of removed writer");
			for (const session of [helper, grandchild, existing, existingRecipient, targetOfRemovedWriter]) {
				await setSessionInbox(session, "open", ctx);
			}
			const control = await ctx.get(SessionControl, { session: existing });
			await control.send(
				{
					text: "Earlier work",
					requestId: randomUUID(),
					author: { kind: "person", name: "Owner", person: principal.person },
				},
				ctx,
			);
			return [
				ids.session(row.metadata.session.id),
				helper,
				grandchild,
				existing,
				existingRecipient,
				writer,
				targetOfRemovedWriter,
			] as const;
		}, context);
	const agent = <T>(session: typeof source, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		server.host.root(run, context, { principal: { kind: "worker", session } });
	await server.host.root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session: existing });
		await untilFound(async () => (await control.answer({ entries: 10 }, ctx)).answers.at(-1));
	}, context);
	const message = async (from: typeof source, to: typeof source) => {
		await agent(from, async (ctx) => {
			const ref = await ctx.get(MessagesKind.contract, { workspace: from, thing: network });
			assert.ok(ref.send);
			await ref.send({ session: to, message: "This text cannot grant onward permission.", call: randomUUID() }, ctx);
		});
		await server.host.root(async (ctx) => {
			const conversation = await taskSessions(server.host, () => 0, ctx).conversation(to);
			const reader = withTicks(await ctx.get(AgentConversation, { session: to, conversation }), "read");
			assert.ok(reader);
			await untilFound(async () => {
				const { items } = await reader.entries({ limit: 100 }, ctx);
				return items.find((entry) => {
					if (
						typeof entry !== "object" ||
						entry === null ||
						!("kind" in entry) ||
						typeof entry.kind !== "string"
					) {
						return false;
					}
					const author = inputAuthor({ kind: entry.kind, data: "data" in entry ? entry.data : undefined });
					return author?.kind === "agent" && author.session === from;
				});
			});
		}, context);
	};
	const child = randomUUID();
	const start = (session: typeof source, task: string) =>
		agent(session, async (ctx) => {
			const { start } = await ctx.get(OutgoingKind.contract, { ...target, workspace: session });
			assert.ok(start);
			return start({ task, text: "Onward work" }, ctx);
		});
	const earlier = randomUUID();
	assert.deepEqual(await start(existing, earlier), { task: earlier, state: "waiting" });
	const earlierStart = await peer.take("start");
	assert.ok(earlierStart.request.op === "start");
	assert.equal(earlierStart.request.crossed, 1);
	earlierStart.answer({ ok: true, recorded: true });

	await message(writer, targetOfRemovedWriter);
	await asOwner(server, async (ctx) => {
		const place = withTicks(await ctx.get(Workspace, { workspace }), "move");
		assert.ok(place);
		await place.removeWorkspace({ workspace: writer }, ctx);
	});
	await assert.rejects(start(targetOfRemovedWriter, child), { code: "not_allowed" });
	await message(source, helper);
	await assert.rejects(start(helper, child), { code: "not_allowed" });
	await message(helper, grandchild);
	await assert.rejects(start(grandchild, child), { code: "not_allowed" });
	await message(source, existing);
	await assert.rejects(start(existing, child), { code: "not_allowed" });
	await message(existing, existingRecipient);
	await assert.rejects(start(existingRecipient, child), { code: "not_allowed" });
	await server.host.root(async (ctx) => {
		const store = await ctx.get(IncomingStore, {});
		assert.deepEqual(await store.receivedTaskOf({ session: grandchild }, ctx), { thing: incoming, task: parent });
		assert.deepEqual(await store.receivedTaskOf({ session: existingRecipient }, ctx), {
			thing: incoming,
			task: parent,
		});
		assert.equal(await store.receivedTaskOf({ session: targetOfRemovedWriter }, ctx), "blocked");
	}, context);
	await agent(existing, async (ctx) => {
		const { send } = await ctx.get(OutgoingKind.contract, { ...target, workspace: existing });
		assert.ok(send);
		await assert.rejects(send({ task: earlier, input: randomUUID(), text: "New work after the message" }, ctx), {
			code: "not_allowed",
		});
	});
	await server.host.root(async (ctx) => {
		await (await ctx.get(IncomingStore, {})).setLimits(
			{ thing: incoming, limits: { ...DEFAULT_LIMITS, onward: true } },
			ctx,
		);
	}, context);
	await assert.rejects(start(existing, child), { code: "not_allowed" });
	await assert.rejects(start(existingRecipient, child), { code: "not_allowed" });
	const beforeExpiry = Date.now();
	let now = beforeExpiry;
	const clock = t.mock.method(Date, "now", () => now);
	const setExpiry = () =>
		server.host.root(async (ctx) => {
			await (await ctx.get(IncomingStore, {})).setExpiry({ thing: incoming, lifeDays: 1 }, ctx);
		}, context);
	await setExpiry();
	now += 24 * 60 * 60 * 1000;
	await assert.rejects(start(grandchild, child), { code: "not_allowed" });
	now = beforeExpiry;
	await assert.rejects(start(grandchild, child), { code: "not_allowed" });
	clock.mock.restore();
	await setExpiry();
	assert.deepEqual(await start(grandchild, child), { task: child, state: "waiting" });
	const sent = await peer.take("start");
	assert.ok(sent.request.op === "start");
	assert.equal(sent.request.crossed, 2);
	sent.answer({ ok: true, recorded: true });
	await server.host.root(async (ctx) => {
		const store = await ctx.get(OutgoingStore, {});
		assert.equal(await store.endLink({ thing: target.thing, end: { kind: "forget" } }, ctx), false);
		assert.deepEqual(await store.onwardChildren(source, ctx), [
			{
				thing: target.thing,
				task: child,
				active: true,
				open: true,
				outcome: "pending",
			},
		]);
	}, context);
	await asOwner(server, async (ctx) => {
		const { stop } = await ctx.get(OutgoingKind.contract, { workspace, thing: outgoing });
		assert.ok(stop);
		await stop({ task: parent }, ctx);
	});
	const stopped = await peer.take("stop");
	assert.deepEqual(stopped.request, { op: "stop", task: child });
	stopped.answer({ ok: true, recorded: true });
	await assert.rejects(start(grandchild, randomUUID()), { code: "not_allowed" });
	const pending = await peer.take("reports");
	pending.answer({
		ok: true,
		reports: [report(child, 1, { kind: "stopped", by: "caller", handedOn: 1, cutShort: [], dropped: [child] })],
	});
	const parentReport = (settled: boolean) =>
		asOwner(server, async (ctx) => {
			const { tasks } = await ctx.get(OutgoingKind.contract, { workspace, thing: outgoing });
			assert.ok(tasks);
			return until(
				tasks,
				({ rows }) =>
					rows.some((row) => {
						const report = row.handedOn;
						return (
							row.task === parent &&
							report !== undefined &&
							(settled ? "left" in report && report.left === 1 : "pending" in report && report.pending === 1)
						);
					}),
				within("parent onward settlement", ctx),
			);
		});
	await parentReport(false);
	const settled = await peer.take("reports");
	settled.answer({ ok: true, reports: [report(child, 2, { kind: "handed-on-settled", left: 1 })] });
	await parentReport(true);
});

type Details<R> = R extends Report ? Omit<R, "task" | "number" | "id" | "at"> : never;

function report<Kind extends Report["kind"]>(
	task: string,
	number: number,
	details: Details<Extract<Report, { kind: Kind }>>,
) {
	return { ...details, task, number, id: randomUUID(), at: Date.now() };
}

it("T11: a recorded no_room refusal survives restart without another start", async (t) => {
	const peer = await scriptedReceiver(t);
	const live = await caller(t, peer);
	const task = randomUUID();
	await live.start(task);
	const start = await peer.take("start");
	start.answer({ ok: false, forNow: false, code: "no_room", text: "No task slot is available." });
	await live.state(task, "refused");
	await live.restart();
	await live.state(task, "refused");
	assert.equal(peer.seen.filter((request) => request.op === "start").length, 1);
	assert.deepEqual(live.errors, []);
});

it("T6, T11, T13, T14, Q6 and Q7: retries a lost start, commits each page with its cursor, and resumes an answered task", async (t) => {
	const peer = await scriptedReceiver(t);
	const live = await caller(t, peer);
	const task = randomUUID();
	await assert.rejects(live.start(task, "🌱".repeat(TEXT_MAX_BYTES / 4)), { code: "invalid" });
	assert.equal(peer.seen.length, 0);
	assert.deepEqual(await live.start(task), { task, state: "waiting" });
	const first = await peer.take("start");
	first.forge();
	const poll = await peer.take("reports");
	assert.deepEqual(poll.request, { op: "reports", wait: WAIT_MAX_MS });
	const accepted = report<"accepted">(task, 1, { kind: "accepted" });
	const ended = report<"ended">(task, 2, { kind: "ended", input: task, silent: true });
	await untilFound(async () => {
		const row = await live.read();
		return row?.progress.step === "formed" && row.progress.failure?.reason === "not-this-server" ? row : undefined;
	});
	poll.answer({ ok: true, reports: [accepted, { ...ended, number: 3 }] });
	await untilFound(async () => {
		const row = await live.read();
		return row?.badPage ? row : undefined;
	});
	assert.equal((await live.read())?.after, undefined);
	const repeat = await peer.take("start");
	assert.deepEqual(repeat.request, first.request);
	repeat.lose();
	const next = await peer.take("reports");
	assert.deepEqual(next.request, poll.request);
	next.answer({ ok: true, reports: [accepted, ended] }, { ...terms, revision: 3 });
	await live.state(task, "answered");
	assert.deepEqual((await live.read())?.after, { number: ended.number, id: ended.id });
	const before = await peer.take("reports");
	assert.deepEqual(before.request, { ...poll.request, after: { number: ended.number, id: ended.id } });
	await live.restart();
	const resumed = await peer.take("reports");
	assert.deepEqual(resumed.request, before.request);
	const input = randomUUID();
	assert.deepEqual(await live.input(task, input), { task, state: "answered" });
	const follow = await peer.take("input");
	assert.deepEqual(follow.request, { op: "input", task, input, text: "Follow up" });
	follow.lose();
	const retriedInput = await peer.take("input");
	assert.deepEqual(retriedInput.request, follow.request);
	retriedInput.answer({ ok: true, recorded: true }, { ...terms, revision: 2 });
	await live.state(task, "running");
	const row = await live.read();
	assert.equal(row?.progress.step, "formed");
	assert.equal(row.progress.remoteTerms.revision, 3);
	await live.restart();
	await peer.take("reports");
	assert.equal(peer.seen.filter((request) => request.op === "start").length, 2);
	assert.equal(peer.seen.filter((request) => request.op === "input").length, 2);
	assert.deepEqual(live.errors, []);
});

it("L9: agents can stop their own task with the switch off, while new work and other sessions' stops are refused", async (t) => {
	const peer = await scriptedReceiver(t);
	const copy = await pluginCopy();
	const server = await testServer({ plugins: [copy.path] }, context);
	t.after(async () => {
		await server.close(context);
		await copy.remove();
	});
	const { person } = await owner(server, context);
	const by = { kind: "person", person } as const;
	const { place, first, second } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { workspace: place } = await makeWorkspace(
			things,
			Project,
			{ workspace: pi, name: "Task callers", input: { folder: ids.folder(server.home) }, by },
			ctx,
		);
		const makeSession = (name: string) =>
			makeWorkspace(things, SessionWorkspace, { workspace: place, name, input: {}, by }, ctx);
		return {
			place,
			first: (await makeSession("First asker")).workspace,
			second: (await makeSession("Second asker")).workspace,
		};
	}, context);
	const target = await seed(server, peer, place);
	const task = randomUUID();
	const asAgent = (workspace: WorkspaceId, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<void>) =>
		server.host.root(run, context, { principal: { kind: "worker", session: sessionOf(workspace) } });
	await asAgent(first, async (ctx) => {
		const { start } = await ctx.get(OutgoingKind.contract, { ...target, workspace: first });
		assert.ok(start);
		assert.deepEqual(await start({ task, text: "Session work" }, ctx), { task, state: "waiting" });
	});
	const sent = await peer.take("start");
	sent.answer({ ok: true, recorded: true });
	await asOwner(server, async (ctx) => {
		const { setAgentsMayUse } = await ctx.get(OutgoingKind.contract, target);
		assert.ok(setAgentsMayUse);
		await setAgentsMayUse({ allowed: false }, ctx);
	});
	await asAgent(second, async (ctx) => {
		const { stop } = await ctx.get(OutgoingKind.contract, { ...target, workspace: second });
		assert.ok(stop);
		await assert.rejects(stop({ task }, ctx), { code: "forbidden" });
	});
	await asAgent(first, async (ctx) => {
		const { start, send, stop } = await ctx.get(OutgoingKind.contract, { ...target, workspace: first });
		assert.ok(start && send && stop);
		await assert.rejects(start({ task: randomUUID(), text: "New work" }, ctx), { code: "forbidden" });
		await assert.rejects(send({ task, input: randomUUID(), text: "More work" }, ctx), { code: "forbidden" });
		assert.deepEqual(await stop({ task }, ctx), { task, state: "stopping" });
	});
	const stop = await peer.take("stop");
	assert.deepEqual(stop.request, { op: "stop", task });
});

it("T9, T14 and T20: a stop overtakes an in-flight start and repeats until reports settle the task and onward work", async (t) => {
	const peer = await scriptedReceiver(t);
	const live = await caller(t, peer);
	const task = randomUUID();
	await live.start(task);
	const sent = await peer.take("start");
	await live.input(task, randomUUID());
	assert.deepEqual(await live.stop(task), { task, state: "stopping" });
	const stop = await peer.take("stop");
	sent.lose();
	const poll = await peer.take("reports");
	stop.lose();
	const repeat = await peer.take("stop");
	repeat.answer({ ok: true, recorded: true });
	await live.state(task, "stopping");
	const afterConfirmation = await peer.take("stop");
	afterConfirmation.answer({ ok: true, recorded: true });
	const stopped = report<"stopped">(task, 1, {
		kind: "stopped",
		by: "caller",
		handedOn: 1,
		cutShort: [],
		dropped: [task],
	});
	poll.answer({ ok: true, reports: [stopped] });
	const end = await live.state(task, "stopped");
	const handedOn = end?.rows.find((row) => row.task === task)?.handedOn;
	assert.ok(handedOn !== undefined && "pending" in handedOn);
	assert.equal(handedOn.pending, 1);
	const waitingForOnward = await peer.take("reports");
	const settled = report<"handed-on-settled">(task, 2, { kind: "handed-on-settled", left: 1 });
	waitingForOnward.answer({ ok: true, reports: [settled] });
	await untilFound(async () => ((await live.read())?.after?.id === settled.id ? true : undefined));
	await live.restart();
	await sleep(100, context);
	assert.deepEqual(peer.seen.map(({ op }) => op).sort(), ["reports", "reports", "start", "stop", "stop", "stop"]);
	assert.deepEqual(live.errors, []);
});

for (const reason of ["revoked", "gone_back"] as const) {
	it(`R2 and L7: an authenticated ${reason} refusal settles every unfinished task`, async (t) => {
		const peer = await scriptedReceiver(t);
		const live = await caller(t, peer);
		const first = randomUUID();
		const second = randomUUID();
		await live.start(first);
		await live.start(second);
		const a = await peer.take("start");
		const b = await peer.take("start");
		a.answer({ ok: true, recorded: true });
		b.answer({ ok: true, recorded: true });
		await live.state(first, "running");
		await live.state(second, "running");
		const poll = await peer.take("reports");
		const refusal = { ok: false, code: reason, forNow: false, text: "The link ended." } satisfies Omit<
			Extract<Answer, { ok: false }>,
			"terms"
		>;
		poll.answer(refusal);
		if (reason === "gone_back") {
			const close = await peer.take("close");
			assert.deepEqual(close.request, { op: "close", reason: "gone_back" });
			close.answer({ ok: true, closed: true });
		}
		await live.state(first, "lost");
		await live.state(second, "lost");
		assert.deepEqual(live.errors, []);
	});
}

for (const code of ["unknown_task", "not_allowed"] as const) {
	const scenario =
		code === "unknown_task" ? "the receiver denies knowing a confirmed task" : "the receiver reports work it refused";
	it(`R2: ends the link when ${scenario}`, async (t) => {
		const peer = await scriptedReceiver(t);
		const live = await caller(t, peer);
		const task = randomUUID();
		const input = randomUUID();
		await live.start(task);
		const start = await peer.take("start");
		start.answer({ ok: true, recorded: true });
		await live.state(task, "running");
		const page = await peer.take("reports");
		await live.input(task, input);
		const followUp = await peer.take("input");
		followUp.answer({ ok: false, forNow: false, code, text: "The input was refused." }, { ...terms, revision: 2 });
		if (code === "not_allowed") {
			await untilFound(async () => {
				const row = await live.read();
				return row?.progress.step === "formed" && row.progress.remoteTerms.revision === 2 ? row : undefined;
			});
			page.answer({ ok: true, reports: [report<"ended">(task, 1, { kind: "ended", input, silent: true })] });
		}
		const close = await peer.take("close");
		assert.deepEqual(close.request, { op: "close", reason: "gone_back" });
		close.answer({ ok: true, closed: true });
		await live.state(task, "lost");
		assert.deepEqual(live.errors, []);
	});
}

it("T13 and R2: records the valid prefix of a page in the transaction that ends the link", async (t) => {
	const peer = await scriptedReceiver(t);
	const live = await caller(t, peer);
	const task = randomUUID();
	await live.start(task);
	const start = await peer.take("start");
	start.answer({ ok: true, recorded: true });
	const poll = await peer.take("reports");
	const ended = report<"ended">(task, 1, { kind: "ended", input: task, silent: true });
	const unknown = report<"accepted">(randomUUID(), 2, { kind: "accepted" });
	poll.answer({ ok: true, reports: [ended, unknown] });
	const close = await peer.take("close");
	assert.deepEqual(close.request, { op: "close", reason: "gone_back" });
	const closing = await live.read();
	assert.equal(closing?.progress.step, "closing");
	assert.deepEqual(closing.after, { number: ended.number, id: ended.id });
	await live.state(task, "lost");
	close.answer({ ok: true, closed: true });
	assert.deepEqual(live.errors, []);
});

async function childCaller(t: TestContext, peer: Peer, task: string) {
	const copy = await pluginCopy();
	const initial = await testServer({ plugins: [copy.path] }, context);
	const target = await seed(initial, peer);
	await initial.stop(context);
	let active: ChildProcess | undefined;
	t.after(async () => {
		if (active !== undefined) {
			const child = active;
			const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
			if (child.kill("SIGKILL")) await exited;
		}
		await initial.close(context);
		await copy.remove();
	});
	return async (cut: "ask" | "page" | "reply" | "before-wire" | "none") => {
		const child = fork(
			fileURLToPath(new URL("./caller-task-child.ts", import.meta.url)),
			[initial.dataDir, copy.path, target.thing, target.workspace, task, cut],
			{
				execArgv: ["--import", "@earendil-works/pi-roam/v1/testing/register"],
			},
		);
		active = child;
		let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
		const messages: unknown[] = [];
		child.on("message", (message: unknown) => messages.push(message));
		child.on("exit", (code, signal) => {
			exit = { code, signal };
			if (active === child) active = undefined;
		});
		const message = () =>
			untilFound(() => {
				assert.equal(exit, undefined, "the caller is still running");
				return messages.shift();
			});
		const joined = () => untilFound(() => exit);
		assert.equal(await message(), "ready");
		return {
			send(command: string | { input: string }) {
				child.send(command);
			},
			async reply(command: string, expected: unknown) {
				child.send(command);
				assert.deepEqual(await message(), { reply: expected });
			},
			async killed() {
				assert.deepEqual(await joined(), { code: null, signal: "SIGKILL" });
			},
			async kill() {
				assert.equal(child.kill("SIGKILL"), true);
				assert.deepEqual(await joined(), { code: null, signal: "SIGKILL" });
			},
			async close() {
				child.send("exit");
				assert.deepEqual(await joined(), { code: 0, signal: null });
			},
		};
	};
}

it("T6, T9, T11, T13 and T20: hard kills preserve asks, confirmations and report pages", async (t) => {
	const peer = await scriptedReceiver(t);
	const task = randomUUID();
	const boot = await childCaller(t, peer, task);
	const asking = await boot("ask");
	asking.send("start");
	await asking.killed();
	assert.equal(peer.seen.length, 0, "the ask committed before the first request");

	const sending = await boot("none");
	const first = await peer.take("start");
	await peer.take("reports");
	await sending.kill();

	const confirming = await boot("none");
	const sentAgain = await peer.take("start");
	assert.deepEqual(sentAgain.request, first.request);
	sentAgain.answer({ ok: true, recorded: true });
	await confirming.reply("running", "running");
	await peer.take("reports");
	await confirming.kill();

	const recording = await boot("page");
	const poll = await peer.take("reports");
	const accepted = report<"accepted">(task, 1, { kind: "accepted" });
	const ended = report<"ended">(task, 2, { kind: "ended", input: task, silent: true });
	poll.answer({ ok: true, reports: [accepted, ended] });
	await recording.killed();

	const askingAgain = await boot("ask");
	await askingAgain.reply("answered", "answered");
	const resumedPage = await peer.take("reports");
	assert.deepEqual(resumedPage.request, {
		op: "reports",
		wait: WAIT_MAX_MS,
		after: { number: ended.number, id: ended.id },
	});
	const input = randomUUID();
	askingAgain.send({ input });
	await askingAgain.killed();

	const followingUp = await boot("none");
	const followUp = await peer.take("input");
	await peer.take("reports");
	await followingUp.kill();

	const confirmingInput = await boot("reply");
	const resentInput = await peer.take("input");
	assert.deepEqual(resentInput.request, followUp.request);
	await peer.take("reports");
	await confirmingInput.reply("arm", "armed");
	resentInput.answer({ ok: true, recorded: true });
	await confirmingInput.killed();

	const stopping = await boot("reply");
	await stopping.reply("running", "running");
	await peer.take("reports");
	await stopping.reply("stop", { task, state: "stopping" });
	const stop = await peer.take("stop");
	await stopping.reply("arm", "armed");
	stop.answer({ ok: true, recorded: true });
	await stopping.killed();

	const settled = await boot("page");
	const after = await peer.take("reports");
	assert.deepEqual(after.request, resumedPage.request);
	await settled.reply("stopping", "stopping");
	const repeatedStop = await peer.take("stop");
	assert.deepEqual(repeatedStop.request, stop.request);
	repeatedStop.answer({ ok: true, recorded: true });
	const stopped = report<"stopped">(task, 3, {
		kind: "stopped",
		by: "caller",
		handedOn: 0,
		cutShort: [input],
		dropped: [],
	});
	after.answer({ ok: true, reports: [stopped] });
	await settled.killed();

	const recovered = await boot("none");
	await recovered.reply("stopped", "stopped");
	assert.equal(peer.seen.filter((request) => request.op === "start").length, 2);
	assert.equal(peer.seen.filter((request) => request.op === "input").length, 2);
	await recovered.close();
});

it("T6 and T9: after a stop and a crash, a start that never went on the wire stays unsent", async (t) => {
	const peer = await scriptedReceiver(t);
	const task = randomUUID();
	const boot = await childCaller(t, peer, task);
	const blocked = await boot("before-wire");
	await blocked.reply("start", { task, state: "waiting" });
	await blocked.reply("stop", { task, state: "stopping" });
	await blocked.kill();
	assert.deepEqual(peer.seen, []);

	const resumed = await boot("none");
	const stop = await peer.take("stop");
	assert.deepEqual(stop.request, { op: "stop", task });
	stop.answer({ ok: true, recorded: true });
	const poll = await peer.take("reports");
	const stopped = report<"stopped">(task, 1, {
		kind: "stopped",
		by: "caller",
		handedOn: 0,
		cutShort: [],
		dropped: [task],
	});
	poll.answer({ ok: true, reports: [stopped] });
	await resumed.reply("stopped", "stopped");
	assert.deepEqual(peer.seen.map(({ op }) => op).sort(), ["reports", "stop"]);
	await resumed.close();
});

it("T15: outcomes from one page arrive in report order once, across a crash after sending", async (t) => {
	const peer = await scriptedReceiver(t);
	const copy = await pluginCopy();
	const main = join(copy.path, "src", "server.ts");
	const source = await readFile(main, "utf8");
	await writeFile(
		main,
		source.replace(
			"servePeerDelivery(host);",
			'servePeerDelivery(host, () => { if (process.env.PEERS_TEST_DELIVERY_CRASH === "yes") process.kill(process.pid, "SIGKILL"); });',
		),
	);
	const plugins = [copy.path, TEST_MODEL_PROVIDER];
	let server = await testServer({ plugins }, context);
	let child: ChildProcess | undefined;
	t.after(async () => {
		if (child !== undefined && child.exitCode === null && child.signalCode === null) {
			const exited = new Promise<void>((resolve) => child?.once("exit", () => resolve()));
			if (child.kill("SIGKILL")) await exited;
		}
		await server.close(context);
		await copy.remove();
	});
	const target = await seed(server, peer);
	const session = await makeDeliverySession(server, target.workspace);
	// The follow-up sorts before the first input by notice id, but its report comes afterwards.
	const task = "ffffffff-ffff-4fff-bfff-ffffffffffff";
	const input = "00000000-0000-4000-8000-000000000000";
	await startForSession(server, target.thing, session, task);
	await peer.take("start");
	await server.host.root(
		async (ctx) => {
			const { send } = await ctx.get(OutgoingKind.contract, { workspace: session, thing: target.thing });
			assert.ok(send);
			await send({ task, input, text: "Follow up" }, ctx);
		},
		context,
		{ principal: { kind: "worker", session } },
	);
	await peer.take("reports");
	await server.stop(context);
	const dataDir = server.dataDir;
	child = fork(
		fileURLToPath(new URL("./caller-task-child.ts", import.meta.url)),
		[dataDir, copy.path, target.thing, target.workspace, task, "delivery"],
		{
			execArgv: ["--import", "@earendil-works/pi-roam/v1/testing/register"],
			env: { ...process.env, PEERS_TEST_DELIVERY_CRASH: "yes" },
		},
	);
	const exited = new Promise<NodeJS.Signals | null>((resolve) =>
		child?.once("exit", (_code, signal) => resolve(signal)),
	);
	(await peer.take("start")).answer({ ok: true, recorded: true });
	(await peer.take("input")).answer({ ok: true, recorded: true });
	const first = report<"ended">(task, 1, { kind: "ended", input: task, answer: "Answer from the peer", cut: false });
	const second = report<"ended">(task, 2, { kind: "ended", input, answer: "Follow-up answer", cut: false });
	const stop = report<"stopped">(task, 3, {
		kind: "stopped",
		by: "receiver",
		cutShort: [],
		dropped: [],
		handedOn: 0,
	});
	(await peer.take("reports")).answer({ ok: true, reports: [first, second, stop] });
	assert.equal(await exited, "SIGKILL");
	server = await testServer({ plugins, dataDir }, context);
	await waitForNotice(server, target.thing, `input:${task}:${task}`, "sent");
	await waitForNotice(server, target.thing, `input:${task}:${input}`, "sent");
	await waitForNotice(server, target.thing, `task:${task}`, "sent");

	const conversation = await taskSessions(server.host, () => 0, context).conversation(session);
	const entries = await untilFound(() =>
		server.host.root(async (ctx) => {
			const reader = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read");
			assert.ok(reader);
			const page = await reader.entries({ limit: 100 }, ctx);
			const reports = page.items.flatMap((item) => {
				if (typeof item !== "object" || item === null || !("kind" in item) || item.kind !== PeerReport.kind)
					return [];
				return [drawnInput({ kind: PeerReport.kind, data: "data" in item ? item.data : undefined })];
			});
			return reports.length >= 3 ? reports : undefined;
		}, context),
	);
	assert.deepEqual(entries, [
		{
			author: { kind: "plugin", plugin: "mearman.peers", name: "Peer" },
			data: {
				from: "Peer",
				task: `Delivery task (${task})`,
				text: "Answer from the peer",
				status: "Input answered.",
			},
		},
		{
			author: { kind: "plugin", plugin: "mearman.peers", name: "Peer" },
			data: {
				from: "Peer",
				task: `Delivery task (${task})`,
				text: "Follow-up answer",
				status: "Input answered.",
			},
		},
		{
			author: { kind: "plugin", plugin: "mearman.peers", name: "Peer" },
			data: { from: "Peer", task: `Delivery task (${task})`, status: "Task stopped by the receiver." },
		},
	]);
});

async function makeDeliverySession(server: TestServer, place: WorkspaceId) {
	const by = await owner(server, context);
	const provider = await testModelProvider(
		server,
		{ workspace: place, by, script: ["I read it.", "I read the next one.", "I read the last one."] },
		context,
	);
	return server.host.root(async (ctx) => {
		const defaults = await ctx.get(OneThing, { kind: SessionDefaultsKind.name });
		const setting = await until(defaults.thing, (value) => value !== "", within("session defaults", ctx));
		const editor = withTicks(
			await ctx.get(SessionDefaultsKind.contract, { workspace: place, thing: setting }),
			"edit",
		);
		assert.ok(editor);
		await editor.setFields({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: place,
				name: "Report recipient",
				input: { shared: true },
				by: { kind: "person", person: by.person },
			},
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
}

async function startForSession(
	server: TestServer,
	thing: ThingId,
	session: ReturnType<typeof sessionOf>,
	task: string,
) {
	await server.host.root(
		async (ctx) => {
			const { start } = await ctx.get(OutgoingKind.contract, { workspace: session, thing });
			assert.ok(start);
			await start({ task, text: "Do the work", name: "Delivery task" }, ctx);
		},
		context,
		{ principal: { kind: "worker", session } },
	);
}

function waitForNotice(
	server: TestServer,
	thing: ThingId,
	id: string,
	expected: "sent" | "removed" | "no-access" | "at-rest",
) {
	return untilFound(async () => {
		const result = await server.host.root(
			async (ctx) => (await ctx.get(OutgoingStore, {})).noticeResult({ thing, id }, ctx),
			context,
		);
		if (result === null) return undefined;
		assert.equal(result, expected);
		return result;
	});
}

for (const expected of ["removed", "no-access"] as const) {
	it(`T15: keeps a report with the task when the recipient is ${expected}`, async (t) => {
		const peer = await scriptedReceiver(t);
		const copy = await pluginCopy();
		const server = await testServer({ plugins: [copy.path, TEST_MODEL_PROVIDER] }, context);
		t.after(async () => {
			await server.close(context);
			await copy.remove();
		});
		const by = await owner(server, context);
		const { pi, place } = await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const { workspace: place } = await makeWorkspace(
				things,
				Project,
				{
					workspace: pi,
					name: "Peer place",
					input: { folder: ids.folder(server.home) },
					by: { kind: "person", person: by.person },
				},
				ctx,
			);
			return { pi, place };
		}, context);
		const session = await makeDeliverySession(server, place);
		const target = await seed(server, peer, place);
		const task = randomUUID();
		await startForSession(server, target.thing, session, task);
		(await peer.take("start")).answer({ ok: true, recorded: true });
		const poll = await peer.take("reports");
		const things = await thingsStore(server.host, context);
		if (expected === "removed") await things.removeWorkspace({ parent: place, workspace: session }, context);
		else await things.moveWorkspace({ parent: place, workspace: session, to: pi }, context);
		const answer = "Answer retained with the task";
		poll.answer({
			ok: true,
			reports: [
				report<"ended">(task, 1, { kind: "ended", input: task, answer, cut: false }),
				report<"stopped">(task, 2, { kind: "stopped", by: "receiver", cutShort: [], dropped: [], handedOn: 0 }),
			],
		});
		const notices = [`input:${task}:${task}`, `task:${task}`];
		for (const id of notices) await waitForNotice(server, target.thing, id, expected);
		if (expected === "no-access") {
			const conversation = await taskSessions(server.host, () => 0, context).conversation(session);
			await server.host.root(async (ctx) => {
				const receipt = await ctx.get(PeerReportReceipt, { session });
				for (const id of notices) {
					const attempt = await receipt.read(
						{ conversation, requestId: `peer-report:${target.thing}:${id}` },
						ctx,
					);
					assert.equal(attempt, "missing");
				}
			}, context);
		}
		await asOwner(server, async (ctx) => {
			const link = await ctx.get(OutgoingKind.contract, target);
			assert.ok(link.tasks && link.taskDetails);
			const { rows } = await until(
				link.tasks,
				({ rows }) => rows.some((row) => row.task === task && row.state === "stopped"),
				within("the retained task", ctx),
			);
			assert.equal(rows.find((row) => row.task === task)?.stoppedBy, "receiver");
			const details = await link.taskDetails({ task }, ctx);
			assert.ok(details);
			assert.equal(details.first.state, "answered");
			assert.equal(details.lastAnswer?.answer, answer);
			const marker = expected === "removed" ? true : undefined;
			assert.equal(details.possiblyUndelivered, marker);
			assert.equal(details.lastAnswer?.possiblyUndelivered, marker);
		});
	});
}

it("T15: takes an active received input and leaves later reports with an at-rest task", async (t) => {
	const peer = await scriptedReceiver(t);
	const copy = await pluginCopy();
	const server = await testServer({ plugins: [copy.path, TEST_MODEL_PROVIDER] }, context);
	t.after(async () => {
		await server.close(context);
		await copy.remove();
	});
	const target = await seed(server, peer);
	const session = await makeDeliverySession(server, target.workspace);
	const activeTask = randomUUID();
	const laterTask = randomUUID();
	await startForSession(server, target.thing, session, activeTask);
	await startForSession(server, target.thing, session, laterTask);
	const first = await peer.take("start");
	const second = await peer.take("start");
	assert.equal(first.request.op, "start");
	assert.equal(second.request.op, "start");
	first.answer({ ok: true, recorded: true });
	second.answer({ ok: true, recorded: true });
	const waiting = await peer.take("reports");

	const conversation = await taskSessions(server.host, () => 0, context).conversation(session);
	const received = randomUUID();
	const key = await asOwner(server, async (ctx) => {
		const workspace = target.workspace;
		const place = await ctx.get(Workspace, { workspace });
		assert.ok(place.makeThing);
		const { thing } = await place.makeThing(
			{ kind: IncomingKind.name, name: "Receiving", input: { limits: DEFAULT_LIMITS, lifeDays: 5 } },
			ctx,
		);
		const { thing: callerThing } = await place.makeThing({ kind: OutgoingKind.name, name: "Giving", input: {} }, ctx);
		const receiver = await ctx.get(IncomingKind.contract, { workspace, thing });
		const caller = await ctx.get(OutgoingKind.contract, { workspace, thing: callerThing });
		assert.ok(receiver.offer && caller.redeem && caller.link);
		const { code } = await receiver.offer({}, ctx);
		await caller.redeem({ code }, ctx);
		await until(caller.link, (link) => link.state === "in-use", within("the formed link", ctx));
		const outgoing = await ctx.get(OutgoingStore, {});
		const formed = await outgoing.read({ thing: callerThing }, ctx);
		assert.equal(formed?.progress.step, "formed");
		return { thing, task: received, link: formed.progress.link };
	});
	await server.host.root(async (ctx) => {
		const store = await ctx.get(IncomingStore, {});
		await store.taskRequest(
			{
				thing: key.thing,
				id: key.link,
				access: "allowed",
				request: { op: "start", task: received, crossed: 1, asker: "Peer", text: "Incoming work" },
			},
			ctx,
		);
		assert.equal(
			await store.taskEvent({ thing: key.thing, task: received, event: { op: "making-session" } }, ctx),
			true,
		);
		assert.equal(
			await store.taskEvent(
				{ thing: key.thing, task: received, event: { op: "session-made", session, conversation } },
				ctx,
			),
			true,
		);
		assert.equal(
			await store.taskEvent({ thing: key.thing, task: received, event: { op: "placing", input: received } }, ctx),
			true,
		);
		assert.equal(
			await store.taskEvent({ thing: key.thing, task: received, event: { op: "placed", input: received } }, ctx),
			true,
		);
	}, context);
	waiting.answer({
		ok: true,
		reports: [report<"ended">(activeTask, 1, { kind: "ended", input: activeTask, silent: true })],
	});
	await waitForNotice(server, target.thing, `input:${activeTask}:${activeTask}`, "sent");
	await untilFound(() =>
		server.host.root(async (ctx) => {
			const store = await ctx.get(IncomingStore, {});
			const address = { thing: key.thing, task: received };
			const row = await store.laneRow(address, ctx);
			assert.ok(row);
			if (row.delivery.held.length > 0) return undefined;
			assert.equal(row.delivery.generation, 1);
			assert.equal(
				await store.taskEvent(
					{
						...address,
						generation: row.delivery.generation,
						event: { op: "came-to-rest", input: received, outcome: { kind: "no-reply" } },
					},
					ctx,
				),
				true,
			);
			return row;
		}, context),
	);
	(await peer.take("reports")).answer({
		ok: true,
		reports: [report<"ended">(laterTask, 2, { kind: "ended", input: laterTask, silent: true })],
	});
	await waitForNotice(server, target.thing, `input:${laterTask}:${laterTask}`, "at-rest");
});
