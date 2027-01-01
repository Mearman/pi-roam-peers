import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	type Evidence,
	type Facts,
	observedReaches,
	onwardOpen,
	permission,
	type TaskOrigin,
} from "../caller/chain.ts";

import { startTask, step } from "../core/caller-task.ts";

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
		observedReaches(evidence, facts(true), now).find(({ session }) => session === grandchild),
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
		observedReaches(evidence, facts(false), now).some(({ session }) => session === empty),
		false,
	);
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
