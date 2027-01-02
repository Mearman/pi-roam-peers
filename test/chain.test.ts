import assert from "node:assert/strict";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT,
	defineFacet,
	method,
	PluginError,
	type SessionId,
	ThingsList,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { ids, testServer } from "@earendil-works/pi-roam/v1/testing";
import {
	chainTranscripts,
	type Evidence,
	type Facts,
	inspectChain,
	MAX_CHAIN_INPUTS,
	onwardOpen,
	permission,
	type TaskOrigin,
} from "../src/caller/chain.ts";
import { startTask, step } from "../src/core/caller-task.ts";
import { MAX_LINKS_CROSSED } from "../src/core/limits.ts";
import { peersPlugin } from "../src/plugin.ts";

const task = ids.session("task");
const helper = ids.session("helper");
const grandchild = ids.session("grandchild");
const existing = ids.session("existing");
const second = ids.session("second");
const third = ids.session("third");
const outside = ids.session("outside");
const other = ids.session("other-task");
const gone = ids.session("gone");
const thing = ids.thing("incoming");
const at = 10;
const now = 50;

it("C1 Q7: a second over-budget ask reads no transcript pages", async (t) => {
	const conversation = ids.conversation("1");
	const watchable = (value: unknown) => ({ watch: async () => ({ value, stop: async () => {} }) });
	let pages = 0;
	const entries = Array.from({ length: MAX_CHAIN_INPUTS + 1 }, (_, index) => ({
		id: index + 1,
		kind: INPUT_ENTRY,
		data: { author: { kind: "person", person: ids.person("writer"), name: "Writer" } },
		model: [{ timestamp: index + 1 }],
	}));
	const references = new Map<unknown, unknown>([
		[Things, { archivedOf: async () => [{ archived: false }] }],
		[
			Workspace,
			{
				granted: new Set(["present"]),
				activity: watchable({ summary: { main: conversation, run: "idle", busy: 0, answeredAt: 0 } }),
			},
		],
		[ThingsList, { list: watchable({ rows: [{ from: null, thing }] }) }],
		[AgentKind.contract, { conversations: watchable({ rows: [] }) }],
		[
			AgentConversation,
			{
				granted: new Set(["read"]),
				entries: async ({ minEntry, limit }: { minEntry: number; limit: number }) => {
					pages++;
					return {
						items: entries.slice(minEntry - 1, minEntry - 1 + limit),
						more: minEntry - 1 + limit < entries.length,
					};
				},
			},
		],
	]);
	const probe = peersPlugin.local("transcript-probe", { version: 1, params: {}, members: { ask: method() } });
	const facet = defineFacet((host) => {
		host.serve(probe, (_params, self) => {
			const { scan } = chainTranscripts(self);
			return {
				ask: async (ctx) => {
					const get = t.mock.method(ctx, "get", async (contract: unknown) => {
						assert.ok(references.has(contract), "unexpected Pi reference");
						return references.get(contract);
					});
					try {
						await scan([task], ctx, MAX_CHAIN_INPUTS);
						return null;
					} finally {
						get.mock.restore();
					}
				},
			};
		});
	});
	const server = await testServer({ facets: [{ name: peersPlugin.name, facet }] }, BACKGROUND_CONTEXT);
	t.after(() => server.close(BACKGROUND_CONTEXT));
	await server.host.root(async (ctx) => {
		const { ask } = await ctx.get(probe, {});
		await assert.rejects(ask(ctx), { code: "not_allowed" });
		const first = pages;
		assert.ok(first > 1);
		await assert.rejects(ask(ctx), { code: "not_allowed" });
		assert.equal(pages, first);
	}, BACKGROUND_CONTEXT);
});

function from(writer: typeof task, at: number) {
	return { kind: "agent", writer, at } as const;
}

const person = { kind: "person", at: 1 } as const;
const base: Evidence = new Map([
	[task, { present: true, inputs: [] }],
	[helper, { present: true, inputs: [from(task, 20)] }],
	[grandchild, { present: true, inputs: [from(helper, 30)] }],
	[existing, { present: true, inputs: [person, from(task, 20)] }],
	[second, { present: true, inputs: [from(existing, 30)] }],
	[third, { present: true, inputs: [from(second, 40)] }],
	[outside, { present: true, inputs: [from(existing, 15)] }],
	[other, { present: true, inputs: [] }],
	[gone, { present: false, inputs: [] }],
]);

function facts(onward: boolean, until = 60, changes: Partial<TaskOrigin> = {}): Facts {
	return {
		origin: (session) =>
			session === task || session === other
				? { thing, session, task: session, at, crossed: 1, ended: false, ...changes }
				: undefined,
		link: () => ({ thing, onward, until }),
		first: at,
	};
}

const linkCases = [
	["off by default", facts(false)],
	["onward allowed", facts(true)],
	["link expired", facts(true, now)],
	["task ended", facts(true, 60, { ended: true })],
	["link ended", { ...facts(true), link: () => undefined }],
] as const;

for (const [name, session, isHelper] of [
	["task's own session", task, true],
	["helper", helper, true],
	["helper's helper", grandchild, true],
	["existing session already written to", existing, false],
	["session reached through an existing session", second, false],
	["session reached through two existing sessions", third, false],
] as const) {
	for (const [rule, state] of linkCases) {
		it(`C1 C2 C3: ${name}, ${rule}`, () => {
			if (rule === "onward allowed" && isHelper)
				assert.deepEqual(permission(base, state, session, now), { crossed: 2, parent: task });
			else assert.throws(() => permission(base, state, session, now), { code: "not_allowed" });
		});
	}
}

it("C1: uses what reached the writer before the input, and ends a cycle", () => {
	const evidence = new Map(base);
	evidence.set(existing, { present: true, inputs: [person, from(outside, 14), from(task, 20)] });
	assert.deepEqual(permission(evidence, facts(false), outside, now), { crossed: 1 });
});

it("C1 Q7: examines each cross-session input a bounded number of times", () => {
	const sessions = Array.from({ length: 6 }, (_, index) => ids.session(`chain-${index}`));
	const session = ids.session("chain-5");
	const inputsPerSession = 40;
	const limit = 8 * sessions.length * inputsPerSession;
	let reads = 0;
	const evidence: Evidence = new Map(
		sessions.map((target, index) => {
			const writer = ids.session(`chain-${(index + sessions.length - 1) % sessions.length}`);
			const inputs = Array.from({ length: inputsPerSession }, (_, offset) => ({
				...from(writer, 0),
				get at() {
					assert.ok(++reads <= limit, `Read more than ${limit} input timestamps`);
					return index * inputsPerSession + offset;
				},
			}));
			return [target, { present: true, inputs }];
		}),
	);
	const state = { ...facts(false), first: undefined };
	assert.deepEqual(permission(evidence, state, session, sessions.length * inputsPerSession), { crossed: 1 });
	assert.ok(reads > 0);
});

for (const [name, input] of [
	["an outside agent writes", from(outside, 25)],
	["another task writes", from(other, 25)],
	["the writer is removed before the ask", from(gone, 25)],
	["an input has no author", { kind: "unknown", at: 25 }],
] as const) {
	for (const [rule, state] of linkCases) {
		it(`C1 C2 C3: refuses onward work after ${name}, ${rule}`, () => {
			const evidence = new Map(base);
			evidence.set(helper, { present: true, inputs: [from(task, 20), input] });
			assert.throws(() => permission(evidence, state, grandchild, now), { code: "not_allowed" });
		});
	}
}

it("C1: a removed writer predating the first received task contributes no unknown task", () => {
	const evidence = new Map(base);
	evidence.set(outside, { present: true, inputs: [from(gone, 9)] });
	assert.deepEqual(permission(evidence, facts(false), outside, now), { crossed: 1 });
});

it("C3: sends the third link and refuses a fourth", () => {
	assert.deepEqual(permission(base, facts(true, 60, { crossed: 2 }), helper, now), { crossed: 3, parent: task });
	assert.throws(() => permission(base, facts(true, 60, { crossed: 3 }), helper, now), { code: "too_many_links" });
});

it("C1: records every origin of a multiply reached session, including one that is unknown", () => {
	const evidence = new Map(base);
	evidence.set(helper, { present: true, inputs: [from(task, 20), from(other, 25), from(gone, 26)] });
	assert.deepEqual(
		inspectChain(evidence, facts(true), grandchild, now)
			.observations()
			.find(({ session }) => session === grandchild),
		{ session: grandchild, roots: [task, other], unknown: true },
	);
});

it("C3: a later message from a helper is checked against the helper's later authors", () => {
	const evidence = new Map(base);
	evidence.set(task, { present: true, inputs: [from(helper, 24), from(helper, 30)] });
	evidence.set(helper, { present: true, inputs: [from(task, 20), from(outside, 26)] });
	assert.throws(() => permission(evidence, facts(true), task, now), { code: "not_allowed" });
});

it("C1: a session with no input is independent even while a received task is running", () => {
	const empty = ids.session("empty");
	const evidence = new Map(base);
	evidence.set(empty, { present: true, inputs: [] });
	assert.deepEqual(permission(evidence, facts(false), empty, now), { crossed: 1 });
	assert.equal(
		inspectChain(evidence, facts(false), empty, now)
			.observations()
			.some(({ session }) => session === empty),
		false,
	);
});

it("C1 Q7: refuses oversized evidence without checking its inputs", () => {
	const input = { kind: "local", at: 1 } as const;
	const inputs = new Array<typeof input>(MAX_CHAIN_INPUTS).fill(input);
	const evidence: Evidence = new Map([[outside, { present: true, inputs }]]);
	assert.deepEqual(permission(evidence, facts(true), outside, now), { crossed: 1 });
	inputs.push({
		kind: "local",
		get at(): 1 {
			return assert.fail("Oversized evidence must be refused before reading its inputs");
		},
	});
	assert.throws(() => permission(evidence, facts(true), outside, now), { code: "not_allowed" });
});

it("C1 Q7: refuses to collect report ancestry beyond the transfer budget", () => {
	const writers = Array.from({ length: 400 }, (_, index) => ids.session(`report-origin-${index}`));
	const evidence = new Map<SessionId, { present: boolean; inputs: ReturnType<typeof from>[] }>();
	const origins = new Map<SessionId, TaskOrigin>();
	for (const writer of writers) {
		evidence.set(writer, { present: true, inputs: [] });
		origins.set(writer, { session: writer, thing, task: writer, at, crossed: 1, ended: false });
	}
	evidence.set(helper, { present: true, inputs: writers.map((writer) => from(writer, 20)) });
	for (let index = 0; index < 250; index++) {
		evidence.set(ids.session(`report-recipient-${index}`), { present: true, inputs: [from(helper, 30)] });
	}
	const state = { ...facts(true), origin: (session: SessionId) => origins.get(session) };
	assert.throws(() => inspectChain(evidence, state, outside, now), { code: "not_allowed" });
});

it("C1 C3: propagates through all writes with the same timestamp", () => {
	const evidence: Evidence = new Map([
		[grandchild, { present: true, inputs: [from(helper, 20)] }],
		[helper, { present: true, inputs: [from(task, 20), { ...person, at: 21 }] }],
		[task, { present: true, inputs: [] }],
	]);
	assert.deepEqual(permission(evidence, facts(true), grandchild, now), { crossed: 2, parent: task });
	assert.deepEqual(
		inspectChain(evidence, facts(false), grandchild, now)
			.observations()
			.find(({ session }) => session === grandchild),
		{ session: grandchild, roots: [task], unknown: false },
	);
});

type Reach = TaskOrigin | "unknown";
type Reached = ReadonlyMap<SessionId | "unknown", Reach>;
type Permission = { crossed: number; parent?: SessionId };

function naivePermission(evidence: Evidence, facts: Facts, session: SessionId, now: number): Permission {
	const tasks = reached(evidence, facts, session, now);
	if (tasks.size === 0) return { crossed: 1 };
	const task = tasks.values().next().value;
	if (
		tasks.size !== 1 ||
		task === undefined ||
		task === "unknown" ||
		task.ended ||
		naiveHelperRoot(evidence, facts, session, now) !== task.session ||
		!onlyFamily(evidence, facts, session, now, task.session)
	) {
		throw new PluginError("not_allowed", "A received task has reached this session.");
	}
	const link = facts.link(task.thing);
	if (link?.onward !== true || link.until <= now) {
		throw new PluginError("not_allowed", "The received task's link does not allow onward work.");
	}
	const crossed = task.crossed + 1;
	if (crossed > MAX_LINKS_CROSSED) throw new PluginError("too_many_links", "The task has crossed too many links.");
	return { crossed, parent: task.session };
}

function reached(
	evidence: Evidence,
	facts: Facts,
	session: SessionId,
	before: number,
	path: ReadonlySet<SessionId> = new Set(),
): Reached {
	const tasks = new Map<SessionId | "unknown", Reach>();
	if (path.has(session)) return tasks;
	const origin = facts.origin(session);
	if (origin !== undefined && origin.at <= before) tasks.set(session, origin);
	const transcript = evidence.get(session);
	const next = new Set(path).add(session);
	for (const input of transcript?.inputs ?? []) {
		if (input.at > before) continue;
		if (input.kind === "unknown" && facts.first !== undefined && facts.first <= input.at) {
			tasks.set("unknown", "unknown");
		}
		if (input.writer !== undefined) {
			for (const [key, task] of reached(evidence, facts, input.writer, input.at, next)) tasks.set(key, task);
		}
	}
	if (transcript?.present === false && tasks.size === 0 && facts.first !== undefined && facts.first <= before) {
		tasks.set("unknown", "unknown");
	}
	return tasks;
}

function naiveHelperRoot(
	evidence: Evidence,
	facts: Pick<Facts, "origin">,
	session: SessionId,
	before: number,
	path = new Set<SessionId>(),
): SessionId | undefined {
	if (path.has(session)) return undefined;
	const root = facts.origin(session);
	if (root !== undefined && root.at <= before) return root.session;
	path.add(session);
	const first = evidence.get(session)?.inputs[0];
	return first?.writer === undefined || first.at > before
		? undefined
		: naiveHelperRoot(evidence, facts, first.writer, first.at, path);
}

function onlyFamily(
	evidence: Evidence,
	facts: Pick<Facts, "origin">,
	session: SessionId,
	before: number,
	root: SessionId,
	seen: ReadonlySet<SessionId> = new Set(),
): boolean {
	if (seen.has(session)) return true;
	const path = new Set(seen).add(session);
	const transcript = evidence.get(session);
	if (transcript?.present !== true) return false;
	return transcript.inputs.every(({ kind, at, writer }) => {
		if (at > before || kind === "local") return true;
		return (
			writer !== undefined &&
			naiveHelperRoot(evidence, facts, writer, at) === root &&
			onlyFamily(evidence, facts, writer, at, root, path)
		);
	});
}

function verdict(check: () => Permission): Permission | string {
	try {
		return check();
	} catch (error) {
		if (!(error instanceof PluginError)) throw error;
		return error.code;
	}
}

it("C1 C2 C3: matches the original recursion on generated transcripts", () => {
	const sessions = [task, helper, grandchild, existing, other, gone];
	const kinds = ["agent", "person", "local", "unknown"] as const;
	let state = 95;
	function pick<T>(items: readonly T[]): T {
		state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
		const item = items[Math.floor((state / 2 ** 32) * items.length)];
		assert.ok(item !== undefined);
		return item;
	}

	for (let index = 0; index < 4_096; index++) {
		const times = [0, 1, 2, 3, 4];
		const origins = new Map<SessionId, TaskOrigin>();
		const evidence: Evidence = new Map(
			sessions.flatMap((session) => {
				if (pick([true, false, false])) {
					origins.set(session, {
						session,
						thing,
						task: session,
						at: pick(times),
						crossed: pick([1, 2, 3]),
						ended: pick([false, false, false, true]),
					});
				}
				if (pick([true, false, false, false]) && session !== task) return [];
				const inputs = Array.from({ length: pick([0, 1, 2, 3]) }, () => {
					const kind = pick(kinds);
					const at = pick(times);
					return kind === "agent" ? from(pick(sessions), at) : { kind, at };
				});
				return [[session, { present: pick([true, true, true, false]), inputs }]];
			}),
		);
		const now = pick(times);
		const onward = pick([true, true, false]);
		const until = pick([2, 5, 5]);
		const first = pick([null, 0, 1, 2]) ?? undefined;
		const facts: Facts = { origin: (session) => origins.get(session), first, link: () => ({ thing, onward, until }) };
		for (const session of sessions) {
			const expected = verdict(() => naivePermission(evidence, facts, session, now));
			assert.deepEqual(
				verdict(() => permission(evidence, facts, session, now)),
				expected,
				`Case ${index}, ${session}`,
			);
			assert.deepEqual(
				verdict(() => inspectChain(evidence, facts, session, now).permission()),
				expected,
				`Case ${index} with report ancestry, ${session}`,
			);
		}
	}
});

it("T5: an answered onward task stays open for a queued input or an undelivered outcome", async () => {
	const id = "00000000-0000-4000-8000-000000000001";
	const asker = "session:helper";
	const waiting = startTask({ op: "start", task: id, crossed: 2, asker: "Agent", text: "Onward work" }, asker);
	const answered = step(
		waiting,
		{
			kind: "report",
			report: { kind: "ended", task: id, input: id, number: 1, id, at, silent: true },
		},
		now,
	).task;
	assert.equal(answered.state, "answered");
	assert.equal(await onwardOpen(answered, async () => false), true);
	assert.equal(await onwardOpen(answered, async () => true), false);

	const queued = step(
		answered,
		{
			kind: "input-asked",
			asker,
			request: { op: "input", task: id, input: "00000000-0000-4000-8000-000000000002", text: "More work" },
		},
		now,
	).task;
	assert.equal(queued.state, "answered");
	assert.equal(await onwardOpen(queued, async () => true), true);

	const lost = step(queued, { kind: "link-ended", reason: "revoked" }, now).task;
	assert.equal(await onwardOpen(lost, async () => false), false);
});
