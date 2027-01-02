import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, it, type TestContext } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	contribute,
	defineFacet,
	method,
	type PiRoamPrincipal,
	sleep,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import {
	Http,
	makeThing,
	makeWorkspace,
	OneThing,
	ServerRuntime,
	ThingRecords,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { ids, owner, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { IncomingKind } from "../src/contract.ts";
import { randomBytes, toBase64url } from "../src/core/bytes.ts";
import { decodeCode } from "../src/core/code.ts";
import { MAX_CODE_LENGTH, MESSAGE_MAX_BYTES, TEXT_MAX_BYTES } from "../src/core/limits.ts";
import { beginRedemption, finishRedemption, readRedemption } from "../src/core/pairing.ts";
import { openAnswer, sealRedemption, sealRequest } from "../src/core/seal.ts";
import { type Request, readAnswer } from "../src/core/wire.ts";
import { peersPlugin } from "../src/plugin.ts";
import { CONFIRM_LIFETIME_MS, makeOffer, OFFER_LIFETIME_MS } from "../src/receiver/offer.ts";
import { RECEIVER_PATH } from "../src/receiver/route.ts";
import { IncomingStore } from "../src/receiver/store.ts";
import { pluginCopy, waitForReceiver } from "./plugin-copy.ts";

const LIMITS = { followUps: false, tasksAtOnce: 2, onward: false };
const LIFE_DAYS = 5;
const CALLER = "Claimed laptop";
let copy: Awaited<ReturnType<typeof pluginCopy>>;
let server: TestServer;

before(async () => {
	copy = await pluginCopy();
	server = await testServer({ plugins: [copy.path] }, context);
	await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(thing, (id) => id !== "", within("the built-in file vault", ctx));
	}, context);
	await waitForReceiver(server, context);
});
after(async () => {
	await server?.close(context);
	await copy?.remove();
});

async function makeLink(place?: WorkspaceId, principal?: Awaited<ReturnType<typeof owner>>) {
	const person = principal ?? (await owner(server, context));
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const workspace = place ?? (await things.pi({}, ctx));
		const { thing } = await makeThing(
			things,
			IncomingKind,
			{
				workspace,
				name: "From the laptop",
				input: { limits: LIMITS, lifeDays: LIFE_DAYS },
				by: { kind: "person", person: person.person },
			},
			ctx,
		);
		const manage = <T>(fn: (ref: Awaited<ReturnType<typeof hold>>, call: Ctx<PiRoamPrincipal>) => Promise<T>) =>
			server.host.root(async (call) => fn(await hold(call), call), context, { principal: person });
		const hold = (call: Ctx<PiRoamPrincipal>) => call.get(IncomingKind.contract, { thing, workspace });
		return { thing, workspace, manage };
	}, context);
}

type ManagedLink = Awaited<ReturnType<typeof makeLink>>;

function offer(link: ManagedLink) {
	return link.manage(async (ref, ctx) => {
		assert.ok(ref.offer);
		return ref.offer({}, ctx);
	});
}

function withdraw(link: ManagedLink) {
	return link.manage(async (ref, ctx) => {
		assert.ok(ref.withdraw);
		await ref.withdraw(ctx);
	});
}

function post(body: unknown, target = server) {
	return fetch(`http://127.0.0.1:${target.port}${RECEIVER_PATH}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function stranger(body: unknown): Promise<void> {
	const response = await post(body);
	assert.equal(response.status, 404);
	assert.equal(await response.text(), "{}");
}

async function observeReads(
	t: TestContext,
	target: TestServer,
	observe: (sql: string, rows: readonly object[]) => void,
) {
	const { store } = (await target.host.registry(ServerRuntime, context)).value;
	type Read<T> = Parameters<typeof store.read<T>>;
	type Executor = Parameters<Read<unknown>[0]>[0];
	const read = store.read.bind(store);
	return t.mock.method(store, "read", <T>(query: Read<T>[0], call: Read<T>[1]) =>
		read((executor) => {
			const observed: Executor = {
				exec: executor.exec.bind(executor),
				run: executor.run.bind(executor),
				runCounted: executor.runCounted.bind(executor),
				async get<R extends object>(...args: Parameters<Executor["get"]>) {
					const row = await executor.get<R>(...args);
					observe(args[0], row === undefined ? [] : [row]);
					return row;
				},
				async all<R extends object>(...args: Parameters<Executor["all"]>) {
					const rows = await executor.all<R>(...args);
					observe(args[0], rows);
					return rows;
				},
			};
			return query(observed);
		}, call),
	);
}

async function redeem(link: ManagedLink) {
	const issued = await offer(link);
	const offered = decodeCode(issued.code);
	const caller = beginRedemption(offered, randomBytes, CALLER);
	const response = await post(caller.message);
	assert.equal(response.status, 200);
	const answer: unknown = await response.json();
	return { ...finishRedemption(caller.state, answer), caller, offered, code: issued.code };
}

async function request(link: Awaited<ReturnType<typeof redeem>>, body: Request) {
	const { message, salt } = sealRequest(link.linkKey, link.link, body);
	const response = await post(message);
	assert.equal(response.status, 200);
	return readAnswer(body.op, openAnswer(link.linkKey, link.link, salt, await response.json()));
}

function onServer<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return server.host.root(fn, context);
}

function inspectLink(id: Uint8Array) {
	return onServer(async (ctx) => (await ctx.get(IncomingStore, {})).byLink({ id: toBase64url(id) }, ctx));
}

it("L2 L4 F1 F6 F7: offers configured terms, waits without recording work, and confirms only on confirm", async () => {
	const local = await makeLink();
	const remote = await redeem(local);
	assert.deepEqual(remote.offered.limits, LIMITS);
	assert.equal(remote.offered.lifeDays, LIFE_DAYS);
	assert.equal(remote.offered.addresses.at(-1)?.origin, `http://127.0.0.1:${server.port}`);
	assert.equal(remote.receiver, remote.offered.receiver);
	await local.manage(async (ref, ctx) => {
		assert.ok(ref.link);
		const waiting = await until(ref.link, (link) => link?.state === "waiting", within("the waiting link", ctx));
		assert.equal(waiting?.state === "waiting" && waiting.claimedName, CALLER);
	});
	for (const body of [
		{ op: "start", task: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46", crossed: 1, asker: "Ada", text: "do it" },
		{
			op: "input",
			task: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46",
			input: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d47",
			text: "follow up",
		},
		{ op: "stop", task: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46" },
		{ op: "reports", wait: 0 },
	] satisfies Request[]) {
		const answer = await request(remote, body);
		assert.equal(!answer.ok && answer.code, "waiting");
	}
	const waiting = await inspectLink(remote.link);
	assert.ok(waiting?.offer && waiting.link?.pending);
	const { offer: waitingOffer } = waiting;
	assert.equal(waiting.link.lastAskedAt, undefined);
	await withdraw(local);
	assert.ok((await inspectLink(remote.link))?.offer);
	for (let repeat = 0; repeat < 2; repeat++) {
		const answer = await request(remote, { op: "confirm" });
		assert.deepEqual(answer, {
			ok: true,
			terms: { limits: LIMITS, expiresAt: remote.expiresAt, revision: remote.revision, versions: [1] },
		});
	}
	await stranger(remote.caller.message);
	const after = await inspectLink(remote.link);
	assert.equal(after?.offer, undefined);
	assert.equal(after?.link?.pending, undefined);
	await onServer(async (ctx) => {
		const secrets = await ctx.get(Secrets, {});
		await assert.rejects(secrets.get({ thing: local.thing, token: waitingOffer.secret }, ctx));
		await assert.rejects(secrets.get({ thing: local.thing, token: waitingOffer.privateKey }, ctx));
	});
	const answer = await request(remote, { op: "reports", wait: 0 });
	assert.deepEqual(answer.ok && "reports" in answer && answer.reports, []);
});

it("F2 Q5 Q7: unsuccessful proofs and all stranger cases have the same response", async () => {
	const local = await makeLink();
	const replaced = beginRedemption(decodeCode((await offer(local)).code), randomBytes, CALLER);
	const good = decodeCode((await offer(local)).code);
	const caller = beginRedemption(good, randomBytes, CALLER);
	const wrong = beginRedemption({ ...good, secret: randomBytes(32) }, randomBytes, CALLER);
	await stranger(replaced.message);
	await stranger(wrong.message);
	await stranger({ ...caller.message, offer: toBase64url(randomBytes(16)) });
	await stranger(sealRequest(randomBytes(32), randomBytes(16), { op: "confirm" }).message);
	await stranger({ v: 1, offer: "short" });
	await stranger("x".repeat(MESSAGE_MAX_BYTES));
	const malformed = await fetch(`http://127.0.0.1:${server.port}${RECEIVER_PATH}`, { method: "POST", body: "{" });
	assert.equal(malformed.status, 404);
	assert.equal(await malformed.text(), "{}");
	const accepted = await post(caller.message);
	assert.equal(accepted.status, 200);
	const linked = finishRedemption(caller.state, await accepted.json());
	await stranger(sealRequest(randomBytes(32), linked.link, { op: "confirm" }).message);
	const anotherSalt = sealRedemption(good.secret, good.id, randomBytes(32), {
		name: CALLER,
		pub: toBase64url(readRedemption(good, caller.message).pub),
	});
	await stranger(anotherSalt);
	const unused = await makeLink();
	const withdrawn = beginRedemption(decodeCode((await offer(unused)).code), randomBytes, CALLER);
	await withdraw(unused);
	await stranger(withdrawn.message);
	const unknown = await post({ v: 2 });
	assert.equal(unknown.status, 200);
	assert.deepEqual(await unknown.json(), { versions: [1] });
});

it("F5: reconciles a vault write before commit and returns the same committed answer after restart", async (t) => {
	const local = await makeLink();
	const offered = decodeCode((await offer(local)).code);
	const caller = beginRedemption(offered, randomBytes, CALLER);
	const tokens = () =>
		onServer(async (ctx) => {
			const records = await ctx.get(ThingRecords, {});
			const page = await records.records.ofThing.page(
				{ owner: ids.plugin("pi.secrets"), thing: local.thing },
				4,
				ctx,
			);
			return page.items.map(({ token }) => token).sort();
		});
	const before = await tokens();
	assert.equal(before.length, 2);
	const runtime = (await server.host.registry(ServerRuntime, context)).value;
	const commit = runtime.store.commit.bind(runtime.store);
	const table = `${IncomingStore.name}:${peersPlugin.id("incoming-links")}`;
	assert.ok(runtime.store.tables.has(table));
	let cut = false;
	const fault = t.mock.method(runtime.store, "commit", (...args: Parameters<typeof commit>) => {
		const [writes, fence, call] = args;
		return commit(
			writes.map((write) => ({
				order: write.order,
				async apply(step) {
					const staged = await write.apply(step);
					if (
						staged.some(
							(entry) =>
								entry.kind === "put" &&
								entry.table === table &&
								entry.row.thing === local.thing &&
								typeof entry.row.linkId === "string" &&
								entry.row.linkId !== "",
						)
					) {
						cut = true;
						throw new Error("Interrupted before the receiver row commit");
					}
					return staged;
				},
			})),
			fence,
			call,
		);
	});
	try {
		const interrupted = await post(caller.message);
		assert.equal(interrupted.status, 500);
		await interrupted.text();
		assert.equal(cut, true);
		assert.equal((await tokens()).length, 3);
	} finally {
		fault.mock.restore();
	}
	server = await server.restart(context);
	await waitForReceiver(server, context);
	assert.deepEqual(await tokens(), before);
	const first = await post(caller.message);
	assert.equal(first.status, 200);
	const bytes = await first.text();
	const second = await post(caller.message);
	assert.equal(second.status, 200);
	assert.equal(await second.text(), bytes);
	// The first answer never reached the caller's pairing code.
	server = await server.restart(context);
	await waitForReceiver(server, context);
	const retried = await post(caller.message);
	assert.equal(retried.status, 200);
	assert.equal(await retried.text(), bytes);
	const sealed: unknown = JSON.parse(bytes);
	const link = finishRedemption(caller.state, sealed);
	assert.ok((await inspectLink(link.link))?.link?.pending);
});

it("Q7: lane reads and task events stay small with maximum-size follow-ups queued", async (t) => {
	const local = await makeLink();
	const remote = await redeem(local);
	await request(remote, { op: "confirm" });
	const thing = local.thing;
	const id = toBase64url(remote.link);
	const text = "x".repeat(TEXT_MAX_BYTES - 2);
	const taskId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
	let bytes = 0;
	const read = await observeReads(t, server, (sql, rows) => {
		if (sql.includes("incoming-input")) bytes += Buffer.byteLength(JSON.stringify(rows));
	});
	try {
		await onServer(async (ctx) => {
			const incoming = await ctx.get(IncomingStore, {});
			await incoming.setLimits({ thing, limits: { ...LIMITS, followUps: true } }, ctx);
			const task = taskId(1);
			const key = { thing, task };
			const accept = async (request: Extract<Request, { op: "start" | "input" }>) => {
				const answer = await incoming.taskRequest({ thing, id, request, access: "allowed" }, ctx);
				assert.equal(readAnswer(request.op, answer).ok, true);
			};
			await accept({ op: "start", task, text: "First", crossed: 1, asker: "Ada" });
			assert.equal(await incoming.taskEvent({ ...key, event: { op: "making-session" } }, ctx), true);
			assert.equal(
				await incoming.taskEvent(
					{
						...key,
						event: { op: "session-made", session: ids.session("bounded-queue"), conversation: "main" },
					},
					ctx,
				),
				true,
			);
			assert.equal(await incoming.taskEvent({ ...key, event: { op: "placing", input: task } }, ctx), true);
			const measure = async () => {
				bytes = 0;
				assert.ok(await incoming.laneRow(key, ctx));
				const lane = bytes;
				bytes = 0;
				assert.equal(await incoming.taskEvent({ ...key, event: { op: "placing", input: task } }, ctx), false);
				return { lane, event: bytes };
			};
			await accept({ op: "input", task, input: taskId(2), text });
			const small = await measure();
			for (let n = 3; n <= 10; n++) await accept({ op: "input", task, input: taskId(n), text });
			const large = await measure();
			assert.deepEqual(large, small);
			assert.ok(large.lane + large.event < TEXT_MAX_BYTES);
			assert.equal((await incoming.placement({ ...key, input: task }, ctx))?.text, "First");
			assert.equal(await incoming.taskEvent({ ...key, event: { op: "placed", input: task } }, ctx), true);
			assert.equal(
				await incoming.taskEvent(
					{
						...key,
						generation: 0,
						event: { op: "came-to-rest", input: task, outcome: { kind: "answer", text: "First reply" } },
					},
					ctx,
				),
				true,
			);
			const details = await incoming.taskDetails(key, ctx);
			assert.deepEqual(details?.lastAnswer, {
				id: task,
				state: "answered",
				text: "First",
				answer: "First reply",
				cut: false,
			});
			const followUp = details?.followUps[0];
			assert.ok(followUp && "text" in followUp);
			assert.equal(followUp.text, text);
			assert.equal(await incoming.taskEvent({ ...key, event: { op: "placing", input: followUp.id } }, ctx), true);
			assert.equal((await incoming.placement({ ...key, input: followUp.id }, ctx))?.text, text);
		});
	} finally {
		read.mock.restore();
	}
});

it("Q5 Q7: the receiver route never scans tasks when vault recovery fails", async (t) => {
	const fixture = await pluginCopy();
	const sourceFile = join(fixture.path, "src", "receiver", "store.ts");
	const source = await readFile(sourceFile, "utf8");
	const keep = "await secrets.keepOnly({ thing: row.thing, tokens }, ctx);";
	assert.ok(source.includes(keep));
	await writeFile(
		sourceFile,
		`import { channel } from "node:diagnostics_channel";\n${source.replace(
			keep,
			`
			const failure = channel("peers-test-vault-recovery");
			if (failure.hasSubscribers) {
				failure.publish(null);
				throw new Error("Test vault recovery failed");
			}
			${keep}
		`,
		)}`,
	);
	const inRoute = new AsyncLocalStorage<boolean>();
	let target = await testServer(
		{
			plugins: [fixture.path],
			facets: [
				{
					name: "test.receiver-reads",
					facet: defineFacet((host) =>
						contribute(host, "test.receiver-reads", (self) =>
							self.contribute(Http, {
								wraps: [
									{
										name: "receiver read scope",
										phase: "observe",
										scope: "all",
										route: `POST ${RECEIVER_PATH}`,
										wrap: (request, next) => inRoute.run(true, () => next(request)),
									},
								],
							}),
						),
					),
				},
			],
		},
		context,
	);
	const fault = channel("peers-test-vault-recovery");
	const failed = Promise.withResolvers<void>();
	const onFault = () => failed.resolve();
	t.after(async () => {
		fault.unsubscribe(onFault);
		await target.close(context);
		await fixture.remove();
	});
	await target.host.root(async (ctx) => {
		const incoming = await ctx.get(IncomingStore, {});
		await incoming.recover(ctx);
		const things = await ctx.get(Things, {});
		await incoming.create(
			{
				thing: ids.thing("recovery-test"),
				place: await things.pi({}, ctx),
				limits: LIMITS,
				lifeDays: LIFE_DAYS,
			},
			ctx,
		);
	}, context);
	fault.subscribe(onFault);
	target = await target.restart(context);
	await failed.promise;
	let scans = 0;
	await observeReads(t, target, (sql) => {
		if (inRoute.getStore() && sql.includes("incoming-tasks")) scans++;
	});
	const message = sealRequest(randomBytes(32), randomBytes(16), { op: "confirm" }).message;
	const responses = [];
	for (let attempt = 0; attempt < 3; attempt++) {
		const response = await post(message, target);
		responses.push({ status: response.status, body: await response.text() });
	}
	assert.equal(scans, 0);
	assert.deepEqual(
		responses,
		Array.from({ length: 3 }, () => ({ status: 404, body: "{}" })),
	);
});

it("T4 T7 V4: startup moves old input bodies and keeps their order, answers and refusals", async (t) => {
	const fixture = await pluginCopy();
	t.after(() => fixture.remove());
	const entry = join(fixture.path, "src", "server.ts");
	const production = await readFile(entry, "utf8");
	const definitions = join(fixture.path, "src", "receiver", "tasks.ts");
	await writeFile(definitions, `${await readFile(definitions, "utf8")}\nexport { InputsV2, Tasks };\n`);
	const key = { thing: ids.thing("old-inputs"), task: "00000000-0000-4000-8000-000000000001" };
	const followUp = "00000000-0000-4000-8000-000000000002";
	const refused = "00000000-0000-4000-8000-000000000003";
	const legacyDeclaration =
		'const LegacyStore = peersPlugin.local("incoming-store", { version: 1, params: {}, members: { seed: method() } });';
	const LegacyStore = peersPlugin.local("incoming-store", { version: 1, params: {}, members: { seed: method() } });
	await writeFile(
		entry,
		`
import { defineFacet, method } from "@earendil-works/pi-roam/v1";
import { peersPlugin } from "./plugin.ts";
import { InputsV2, Tasks } from "./receiver/tasks.ts";
${legacyDeclaration}
export default defineFacet((host) => {
	host.serve(LegacyStore, (_params, self) => {
		const inputs = self.table(InputsV2);
		const tasks = self.table(Tasks);
		return { seed: (ctx) => self.tx(async (tx) => {
			const key = ${JSON.stringify(key)};
			const followUp = ${JSON.stringify(followUp)};
			const refused = ${JSON.stringify(refused)};
			tx.put(tasks, {
				...key, recorded: true, askedAt: 1,
				metadata: {
					kind: "task", id: key.task, state: "working", crossed: 1, asker: "Ada", startDigest: "first",
					session: { phase: "made", id: "old-session", conversation: "1" },
					stopRecorded: false, handedOn: { pending: 0, left: [] }, awaitingSettlement: false,
				},
				delivery: { generation: 0, held: [] },
			});
			tx.put(inputs, {
				...key, position: 0, id: key.task, answered: true,
				input: { id: key.task, phase: "answered", digest: "first", text: "Old first input", outcome: { answer: "Old reply", cut: false } },
			});
			tx.put(inputs, {
				...key, position: 1, id: followUp,
				input: { id: followUp, phase: "placing", digest: "second", text: "Old follow-up", answeredAt: 3 },
			});
			tx.put(inputs, { ...key, position: -1, id: refused, refusal: { digest: "third", reason: "not_allowed" } });
			return null;
		}, ctx) };
	});
});
`,
	);
	let target = await testServer({ plugins: [fixture.path] }, context);
	t.after(() => target.close(context));
	await target.host.root(async (ctx) => (await ctx.get(LegacyStore, {})).seed(ctx), context);
	await writeFile(entry, production);
	target = await target.restart(context);
	await target.host.root(async (ctx) => {
		const incoming = await ctx.get(IncomingStore, {});
		await incoming.recover(ctx);
		const answered = { id: key.task, text: "Old first input", state: "answered", answer: "Old reply", cut: false };
		assert.deepEqual(await incoming.taskDetails(key, ctx), {
			first: answered,
			lastAnswer: answered,
			followUps: [
				{ id: refused, state: "refused", refusal: "not_allowed" },
				{ id: followUp, text: "Old follow-up", state: "accepted" },
			],
		});
	}, context);
});

it("F2 F5: only one of two concurrent redemptions can create a link, in twenty races", async () => {
	for (let attempt = 0; attempt < 20; attempt++) {
		const local = await makeLink();
		const offered = decodeCode((await offer(local)).code);
		const first = beginRedemption(offered, randomBytes, CALLER);
		const second = beginRedemption(offered, randomBytes, "Another laptop");
		const responses = await Promise.all([post(first.message), post(second.message)]);
		assert.deepEqual(responses.map((response) => response.status).sort(), [200, 404]);
		const [left, right] = responses;
		assert.ok(left && right);
		const winner = left.status === 200 ? first : second;
		const accepted = left.status === 200 ? left : right;
		const refused = left.status === 200 ? right : left;
		assert.equal(await refused.text(), "{}");
		const formed = finishRedemption(winner.state, await accepted.json());
		assert.equal((await inspectLink(formed.link))?.thing, local.thing);
	}
});

it("F5 F6 L6: retries past offer expiry, ends unconfirmed links, and latches the expiry of a confirmed link", async (t) => {
	const clock = Date.now();
	let now = clock;
	t.mock.method(Date, "now", () => now);
	const local = await makeLink();
	const issued = await offer(local);
	const caller = beginRedemption(decodeCode(issued.code), randomBytes, CALLER);
	now += OFFER_LIFETIME_MS - 1;
	const first = await post(caller.message);
	assert.equal(first.status, 200);
	const answer: unknown = await first.json();
	now += 2;
	const repeated = await post(caller.message);
	assert.equal(repeated.status, 200);
	assert.deepEqual(await repeated.json(), answer);
	const formed = {
		...finishRedemption(caller.state, answer),
		caller,
		offered: decodeCode(issued.code),
		code: issued.code,
	};
	now += CONFIRM_LIFETIME_MS;
	await onServer(async (ctx) => (await ctx.get(IncomingStore, {})).sweep(ctx));
	await stranger(caller.message);
	const late = await request(formed, { op: "confirm" });
	assert.equal(!late.ok && late.code, "revoked");

	const closed = await redeem(await makeLink());
	const close = await request(closed, { op: "close" });
	assert.equal(close.ok && "closed" in close && close.closed, true);
	await stranger(closed.caller.message);

	const link = await redeem(await makeLink());
	assert.equal((await request(link, { op: "confirm" })).ok, true);
	const start = {
		op: "start",
		task: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46",
		crossed: 1,
		asker: "Ada",
		text: "do it",
	} satisfies Request;
	now = link.expiresAt;
	const expired = await request(link, start);
	assert.equal(!expired.ok && expired.code, "expired");
	now = clock;
	const stillExpired = await request(link, start);
	assert.equal(!stillExpired.ok && stillExpired.code, "expired");
	const reports = await request(link, { op: "reports", wait: 0 });
	assert.deepEqual(reports.ok && "reports" in reports && reports.reports, []);
});

it("L6: the sweep latches expiry without a request, even if the clock goes back", async (t) => {
	const beforeExpiry = Date.now();
	let now = beforeExpiry;
	t.mock.method(Date, "now", () => now);
	const remote = await redeem(await makeLink());
	await request(remote, { op: "confirm" });

	now = remote.expiresAt;
	await onServer(async (ctx) => (await ctx.get(IncomingStore, {})).sweep(ctx));
	now = beforeExpiry;
	const start = await request(remote, {
		op: "start",
		task: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46",
		crossed: 1,
		asker: "Ada",
		text: "do it",
	});
	assert.equal(!start.ok && start.code, "expired");
	assert.equal((await request(remote, { op: "reports", wait: 0 })).ok, true);
});

it("F7 Q7: includes the longest prefix that fits and reports omitted addresses", () => {
	const origins = Array.from(
		{ length: 11 },
		(_, index) => `https://${index}${"a".repeat(62)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(60)}`,
	);
	const { code, omittedAddresses } = makeOffer({
		receiver: "😀".repeat(80),
		origins,
		limits: LIMITS,
		lifeDays: LIFE_DAYS,
		now: Date.now(),
	});
	const included = decodeCode(code).addresses.map(({ origin }) => origin);
	assert.equal(included.length, 8);
	assert.ok(code.length <= MAX_CODE_LENGTH);
	assert.deepEqual([...included, ...omittedAddresses], origins);
});

async function searchFiles(folder: string, values: readonly (string | Buffer)[]): Promise<void> {
	for (const entry of await readdir(folder, { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) await searchFiles(path, values);
		if (entry.isFile()) {
			const content = await readFile(path);
			for (const value of values) assert.equal(content.includes(value), false, `clear secret in ${entry.name}`);
		}
	}
}

it("V5: the offer and link secrets are absent from the state, persisted files and server errors", async () => {
	const local = await makeLink();
	const link = await redeem(local);
	const row = await inspectLink(link.link);
	assert.ok(row?.offer && row.link);
	const offerKeyToken = row.offer.privateKey;
	const offerPrivate = await onServer(async (ctx) =>
		(await ctx.get(Secrets, {})).get({ thing: local.thing, token: offerKeyToken }, ctx),
	);
	const bytes = [link.offered.secret, link.linkKey, offerPrivate];
	const texts = [link.code, ...bytes.map(toBase64url)];
	await local.manage(async (ref, ctx) => {
		assert.ok(ref.link);
		const waiting = await until(ref.link, (value) => value?.state === "waiting", within("the waiting link", ctx));
		for (const text of texts) assert.equal(JSON.stringify(waiting).includes(text), false);
	});
	const runtime = (await server.host.registry(ServerRuntime, context)).value;
	for (const folder of new Set([runtime.stateDir, runtime.dataDir]))
		await searchFiles(folder, [...bytes.map((value) => Buffer.from(value)), ...texts]);
	for (const text of texts) assert.equal(JSON.stringify(server.errors).includes(text), false);
});

it("L4 L6: limits and expiry increment the revision and take effect on the next request", async (t) => {
	const initial = Date.now();
	let now = initial;
	t.mock.method(Date, "now", () => now);
	const local = await makeLink();
	const remote = await redeem(local);
	await request(remote, { op: "confirm" });
	now = remote.expiresAt;
	assert.equal((await request(remote, { op: "reports", wait: 0 })).ok, true);
	const limits = { followUps: true, tasksAtOnce: 1, onward: true };
	await local.manage(async (ref, ctx) => {
		assert.ok(ref.setLimits && ref.setExpiry);
		await ref.setLimits({ limits }, ctx);
		const changed = await request(remote, { op: "confirm" });
		assert.deepEqual(changed.terms, { ...changed.terms, limits, revision: remote.revision + 1 });
		await ref.setExpiry({ lifeDays: 365 }, ctx);
	});
	const changed = await request(remote, { op: "confirm" });
	assert.deepEqual(changed.terms, {
		limits,
		expiresAt: now + 365 * 24 * 60 * 60 * 1000,
		revision: remote.revision + 2,
		versions: [1],
	});
});

it("L5 L7: a revocation refuses every operation and preserves the first refusal", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const local = await makeLink();
	const remote = await redeem(local);
	await request(remote, { op: "confirm" });
	await local.manage(async (ref, ctx) => {
		assert.ok(ref.revoke);
		await ref.revoke(ctx);
	});
	assert.equal((await inspectLink(remote.link))?.link?.callerTold, false);
	const first = now;
	const task = "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46";
	for (const body of [
		{ op: "start", task, crossed: 1, asker: "Ada", text: "do it" },
		{ op: "input", task, input: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d47", text: "again" },
		{ op: "stop", task },
		{ op: "reports", wait: 0 },
		{ op: "confirm" },
		{ op: "close" },
	] satisfies Request[]) {
		const answer = await request(remote, body);
		assert.equal(!answer.ok && answer.code, "revoked");
		now += 1;
	}
	const link = (await inspectLink(remote.link))?.link;
	assert.equal(link?.firstToldAt, first);
	assert.equal(link?.ended, "revoked");
});

it("L8 R2: a lost close answer can be fetched again and the end reason stands", async () => {
	const remote = await redeem(await makeLink());
	await request(remote, { op: "confirm" });
	await request(remote, { op: "close", reason: "gone_back" });
	const repeat = await request(remote, { op: "close" });
	assert.ok(repeat.ok && "closed" in repeat && repeat.closed);
	const reports = await request(remote, { op: "reports", wait: 0 });
	assert.equal(!reports.ok && reports.code, "gone_back");
	assert.equal((await inspectLink(remote.link))?.link?.ended, "gone-back");
});

it("R2: a receiver-detected end tells a caller why even if the caller asks to close", async () => {
	const local = await makeLink();
	const remote = await redeem(local);
	await request(remote, { op: "confirm" });
	await onServer(async (ctx) => {
		await (await ctx.get(IncomingStore, {})).endLink({ thing: local.thing, why: "gone-back" }, ctx);
	});
	const close = await request(remote, { op: "close" });
	assert.equal(!close.ok && close.code, "gone_back");
	assert.equal((await inspectLink(remote.link))?.link?.ended, "gone-back");
});

it("L7 Q5 V5: removing an ended link from a live place forgets its route and key", async () => {
	const { workspace } = await makePlace();
	const local = await makeLink(workspace);
	const remote = await redeem(local);
	await request(remote, { op: "confirm" });
	const row = await inspectLink(remote.link);
	assert.ok(row?.link);
	const { id, key: token } = row.link;
	const task = "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46";
	await onServer(async (ctx) => {
		const store = await ctx.get(IncomingStore, {});
		const start = { op: "start", task, crossed: 1, asker: "Ada", text: "do it" } satisfies Request;
		const answer = await store.taskRequest({ thing: local.thing, id, request: start, access: "allowed" }, ctx);
		assert.equal(readAnswer("start", answer).ok, true);
		assert.ok(await store.taskDetails({ thing: local.thing, task }, ctx));
	});
	await local.manage(async (ref, ctx) => {
		assert.ok(ref.revoke);
		await ref.revoke(ctx);
	});
	await onServer(async (ctx) => (await ctx.get(Things, {})).remove({ thing: local.thing }, ctx));
	const retired = within("the incoming link's vault token to retire", context);
	const binding = { owner: ids.plugin("pi.secrets"), thing: local.thing, token };
	await onServer(async (ctx) => {
		const records = await ctx.get(ThingRecords, {});
		while (await records.isBound(binding, ctx)) await sleep(10, retired);
	});
	const { message } = sealRequest(remote.linkKey, remote.link, { op: "confirm" });
	await stranger(message);
	assert.equal(await inspectLink(remote.link), null);
	await onServer(async (ctx) => {
		const store = await ctx.get(IncomingStore, {});
		assert.equal(await store.taskDetails({ thing: local.thing, task }, ctx), null);
	});
});

it("L7 L10: a removed place leaves an authenticated refusal for 30 days", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { workspace, parent } = await makePlace();
	const local = await makeLink(workspace);
	const remote = await redeem(local);
	await request(remote, { op: "confirm" });
	await (await thingsStore(server.host, context)).removeWorkspace({ parent, workspace }, context);
	await waitForRetention(remote.link);
	const retained = await inspectLink(remote.link);
	assert.equal(retained?.link?.ended, "revoked");
	assert.ok(retained?.link?.sealedKey);
	const answer = await request(remote, { op: "reports", wait: 0 });
	assert.equal(!answer.ok && answer.code, "revoked");
	now += 30 * 24 * 60 * 60 * 1000;
	await onServer(async (ctx) => (await ctx.get(IncomingStore, {})).sweep(ctx));
	const { message } = sealRequest(remote.linkKey, remote.link, { op: "confirm" });
	await stranger(message);
});

async function waitForRetention(id: Uint8Array): Promise<void> {
	const waiting = within("the removed link's retained key", context);
	while ((await inspectLink(id))?.link?.sealedKey === undefined) await sleep(10, waiting);
}

async function makePlace(): Promise<{ workspace: WorkspaceId; parent: WorkspaceId }> {
	const person = (await owner(server, context)).person;
	return onServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const parent = await things.pi({}, ctx);
		const { workspace } = await makeWorkspace(
			things,
			Project,
			{ workspace: parent, name: "Receiver", input: { folder: server.home }, by: { kind: "person", person } },
			ctx,
		);
		return { workspace, parent };
	});
}

it("L10: removing a place revokes its formed links and withdraws unused offers", async () => {
	const { workspace, parent } = await makePlace();
	const formed = await redeem(await makeLink(workspace));
	await request(formed, { op: "confirm" });
	const unused = await offer(await makeLink(workspace));
	const unusedRedemption = beginRedemption(decodeCode(unused.code), randomBytes, CALLER);
	await (await thingsStore(server.host, context)).removeWorkspace({ parent, workspace }, context);
	await waitForRetention(formed.link);
	const answer = await request(formed, { op: "confirm" });
	assert.equal(!answer.ok && answer.code, "revoked");
	await stranger(unusedRedemption.message);
});

it("L3: taking away the offerer's right to make sessions refuses new work without ending the link", async () => {
	const { workspace } = await makePlace();
	const source = { kind: "plugin", plugin: ids.plugin("test.maker") } as const;
	const things = await thingsStore(server.host, context);
	const person = await things.createPerson({ name: "Offerer", madeBy: source }, context);
	const role = (role: "admin" | "none") =>
		things.setRole({ workspace, party: { kind: "person", person }, role, source, by: source }, context);
	await role("admin");
	const remote = await redeem(await makeLink(workspace, { kind: "person", person, name: "Offerer" }));
	await request(remote, { op: "confirm" });
	await role("none");
	const start = {
		op: "start",
		task: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46",
		crossed: 1,
		asker: "Ada",
		text: "do it",
	} satisfies Request;
	const refused = await request(remote, start);
	assert.equal(!refused.ok && refused.code, "not_allowed");
	assert.equal((await inspectLink(remote.link))?.link?.ended, undefined);
	await role("admin");
	const restored = await request(remote, { ...start, task: "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d47" });
	assert.notEqual(!restored.ok && restored.code, "not_allowed");
});
