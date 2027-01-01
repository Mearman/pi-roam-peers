import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ANSWER_MAX_BYTES, LINK_MAX_INPUTS } from "../core/limits.ts";
import { nextWork, type ReceiverEvent, type ReceiverLink, type ReceiverTask, step } from "../core/receiver-task.ts";
import { readAnswer, sizeOf } from "../core/wire.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const taskId = id(1);
const followUp = id(2);
const now = 100;
const link: ReceiverLink = {
	state: "active",
	access: "allowed",
	terms: { limits: { followUps: true, tasksAtOnce: 1, onward: false }, expiresAt: 200, revision: 0, versions: [1] },
	idCount: 1,
	unfinished: 0,
	nextReportNumber: 1,
};
const start: ReceiverEvent = {
	op: "start",
	task: taskId,
	crossed: 1,
	asker: "Ada",
	name: "Read this",
	text: "first",
	digest: "first",
	idHeldElsewhere: false,
};
const input: ReceiverEvent = {
	op: "input",
	task: taskId,
	input: followUp,
	text: "next",
	digest: "next",
	idHeldElsewhere: false,
};
const stop: ReceiverEvent = { op: "stop", task: taskId };
const making: ReceiverEvent = { op: "making-session" };
const made: ReceiverEvent = { op: "session-made", session: "session", conversation: "conversation" };
const placing: ReceiverEvent = { op: "placing", input: taskId, answeredAt: 80 };
const placed: ReceiverEvent = { op: "placed", input: taskId };
const rest: ReceiverEvent = { op: "came-to-rest", input: taskId, outcome: { kind: "answer", text: "done" } };
const unknown: ReceiverEvent = { op: "placement-unknown", input: taskId };
const written: ReceiverEvent = { op: "taken-over", cause: "written" };
const stopDone: ReceiverEvent = { op: "stop-done" };
const ended: ReceiverEvent = { op: "ended" };
const handedOn: ReceiverEvent = { op: "handed-on", tasks: { a: "pending", b: "pending" } };
const failed: ReceiverEvent = { op: "failed", reason: "no-model" };

function tick(task: ReceiverTask | undefined, event: ReceiverEvent, current = link, at = now) {
	const number = current.nextReportNumber;
	return step(current, task, { ...event, reportIds: [id(100 + number), id(101 + number)] }, at);
}

function through(...events: ReceiverEvent[]): ReceiverTask {
	let task: ReceiverTask | undefined;
	for (const event of events) task = tick(task, event).task;
	assert.ok(task);
	return task;
}

describe("receiver task transitions", () => {
	const accepted = through(start);
	const working = through(start, making, made, placing, placed);
	const answered = through(start, making, made, placing, placed, rest);
	const broken = through(start, failed);
	const stopped = through(start, stop);
	const refused = tick(undefined, start, link, link.terms.expiresAt).task;

	// Each row covers absent, accepted, working, answered, failed, stopped and refused, in that order.
	const matrix: ReadonlyArray<readonly [ReceiverEvent, readonly string[]]> = [
		[start, ["accepted", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[input, ["absent", "accepted", "working", "working", "failed", "stopped", "refused"]],
		[stop, ["stopped", "stopped", "working", "answered", "failed", "stopped", "refused"]],
		[making, ["absent", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[made, ["absent", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[placing, ["absent", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[placed, ["absent", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[rest, ["absent", "accepted", "answered", "answered", "failed", "stopped", "refused"]],
		[unknown, ["absent", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[written, ["absent", "stopped", "stopped", "stopped", "failed", "stopped", "refused"]],
		[stopDone, ["absent", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[ended, ["absent", "stopped", "working", "answered", "failed", "stopped", "refused"]],
		[handedOn, ["absent", "accepted", "working", "answered", "failed", "stopped", "refused"]],
		[failed, ["absent", "failed", "working", "answered", "failed", "stopped", "refused"]],
	];

	for (const [event, expected] of matrix) {
		it(`T2 applies ${event.op} in each receiver state`, () => {
			const tasks = [undefined, accepted, working, answered, broken, stopped, refused];
			assert.deepEqual(
				tasks.map((task) => tick(task, event).task?.state ?? "absent"),
				expected,
			);
		});
	}

	it("T1, T4, T5 make one session and hold every follow-up until the previous input has come to rest", () => {
		const accepted = tick(undefined, start);
		assert.equal(accepted.next.kind, "make-session");
		const ready = through(start, input, making, made);
		assert.strictEqual(tick(ready, { ...made, session: "other" }).task, ready);
		assert.deepEqual(nextWork(ready), { kind: "place", input: ready.kind === "task" && ready.inputs[0] });
		const inFlight = through(start, input, making, made, placing, placed, handedOn);
		assert.deepEqual(nextWork(inFlight), { kind: "wait" });
		const notified = tick(inFlight, { op: "handed-on", tasks: { a: { left: 0 }, b: { left: 0 } } });
		assert.deepEqual(notified.next, { kind: "wait" });
		assert.ok(notified.task);
		const finished = tick(notified.task, rest);
		assert.equal(finished.task?.state, "working");
		assert.equal(finished.next.kind === "place" && finished.next.input.id, followUp);
		const silent = tick(through(start, making, made, placing, placed), { ...rest, outcome: { kind: "no-reply" } });
		assert.deepEqual(silent.reports, [
			{ kind: "ended", number: 1, id: id(101), task: taskId, at: now, input: taskId, silent: true },
		]);
	});

	it("T3 takes the last slot once, and an Answered task must take a slot again", () => {
		const busy = { ...link, unfinished: 1 };
		assert.deepEqual(tick(undefined, start, busy).answer, {
			ok: false,
			code: "busy",
			forNow: true,
			text: "The link is at its task limit.",
			terms: link.terms,
		});
		assert.equal(tick(undefined, start, busy).task, undefined);
		const answered = through(start, making, made, placing, placed, rest);
		assert.strictEqual(tick(answered, input, busy).task, answered);
		assert.equal(tick(answered, input, busy).answer?.ok, false);
		assert.equal(tick(answered, input).task?.state, "working");
		const working = through(start, making, made, placing, placed);
		assert.equal(tick(working, input, busy).answer?.ok, true);
	});

	it("T3 records no_room for a multi-hop start and follow-up that need a slot", () => {
		const busy = { ...link, unfinished: 1 };
		const forwarded = { ...start, crossed: 2 };
		const refused = tick(undefined, forwarded, busy);
		assert.equal(refused.answer?.ok === false && refused.answer.code, "no_room");
		assert.deepEqual(tick(refused.task, forwarded).answer, refused.answer);

		const answered = through(forwarded, making, made, placing, placed, rest);
		const followUp = tick(answered, input, busy);
		assert.equal(followUp.answer?.ok === false && followUp.answer.code, "no_room");
		assert.deepEqual(tick(followUp.task, input).answer, followUp.answer);
		assert.equal(tick(through(forwarded), input, busy).answer?.ok, true);
	});

	it("T7, Q3, Q4 replay recorded starts and inputs in every later state and refuse changed content", () => {
		const states: ReceiverEvent[][] = [
			[],
			[making],
			[making, made, placing],
			[making, made, placing, placed],
			[making, made, placing, placed, rest],
			[failed],
			[stop],
		];
		for (const events of states) {
			const task = through(start, input, ...events);
			for (const event of [start, input]) {
				const result = tick(task, event, { ...link, idCount: LINK_MAX_INPUTS }, 201);
				assert.strictEqual(result.task, task);
				assert.deepEqual(result.answer, { ok: true, recorded: true, terms: link.terms });
				assert.deepEqual(result.reports, []);
				const conflict = tick(task, { ...event, digest: "changed" });
				assert.strictEqual(conflict.task, task);
				assert.equal(conflict.answer?.ok === false && conflict.answer.code, "conflict");
			}
		}
		const refused = tick(undefined, start, link, 200);
		assert.equal(refused.task?.state, "refused");
		assert.deepEqual(tick(refused.task, start).answer, refused.answer);
		assert.equal(tick(refused.task, { ...start, digest: "changed" }).answer?.ok, false);
		const denied = tick(through(start), input, { ...link, access: "not_allowed" });
		assert.equal(denied.answer?.ok === false && denied.answer.code, "not_allowed");
		assert.deepEqual(tick(denied.task, input).answer, denied.answer);
		assert.strictEqual(tick(denied.task, input).task, denied.task);
		const refusedUnknown = tick(undefined, input);
		assert.equal(refusedUnknown.answer?.ok === false && refusedUnknown.answer.code, "unknown_task");
		assert.equal(refusedUnknown.task, undefined);
	});

	it("Q7 bounds the combined id count and still records the first stop of a held task", () => {
		const full = { ...link, idCount: LINK_MAX_INPUTS };
		for (const result of [tick(undefined, start, full), tick(through(start), input, full)]) {
			assert.equal(result.answer?.ok === false && result.answer.code, "full");
			assert.deepEqual(result.reports, []);
		}
		assert.equal(tick(undefined, start, full).task, undefined);
		const unknownInput = tick(undefined, input, full);
		assert.equal(unknownInput.answer?.ok === false && unknownInput.answer.code, "unknown_task");
		assert.deepEqual(tick(undefined, stop, full).answer, { ok: true, outcome: "stopped", terms: link.terms });
		assert.equal(tick(undefined, stop, full).task, undefined);
		const result = tick(through(start), stop, full);
		assert.equal(result.task?.state, "stopped");
		assert.strictEqual(tick(result.task, stop, full).task, result.task);
		for (const terms of [link, full]) {
			const endedInput = tick(result.task, input, terms);
			assert.equal(endedInput.answer?.ok === false && endedInput.answer.code, "ended");
			if (terms === full) assert.strictEqual(endedInput.task, result.task);
		}
	});

	it("T7 Q7 answers each repeated stop without changing the task, reports or pending work", () => {
		const running = [start, making, made, placing, placed];
		const full = { ...link, idCount: LINK_MAX_INPUTS };
		const cases = [
			tick(undefined, stop),
			tick(through(start), stop),
			tick(through(start, making, made), stop),
			tick(through(...running), stop),
			tick(through(...running, rest), stop),
			tick(through(...running, failed), stop),
			tick(through(...running, failed, stopDone), stop),
			tick(through(...running, stop, stopDone), stop),
			tick(through(...running, handedOn, written), stop),
			tick(tick(undefined, start, link, link.terms.expiresAt).task, stop),
			tick(undefined, stop, full),
		];
		for (const first of cases) {
			const repeat = tick(first.task, stop, full);
			assert.strictEqual(repeat.task, first.task);
			assert.deepEqual(repeat.answer, first.answer);
			assert.deepEqual(repeat.reports, []);
			assert.deepEqual(repeat.next, first.next);
		}
	});

	it("L3, L4, L6, L7 and C3 check live terms while preserving recorded requests on active links", () => {
		const blocked = { ...link, terms: { ...link.terms, limits: { ...link.terms.limits, followUps: false } } };
		const denied = tick(through(start), input, blocked);
		assert.equal(denied.answer?.ok === false && denied.answer.code, "not_allowed");
		assert.equal(tick(undefined, { ...start, crossed: 4 }).answer?.ok === false, true);
		assert.equal(tick(undefined, { ...start, crossed: 3 }).answer?.ok, true);
		const collision = tick(through(start), { ...input, idHeldElsewhere: true });
		assert.equal(collision.answer?.ok === false && collision.answer.code, "conflict");
		const unavailable = tick(undefined, start, { ...link, access: "unavailable" });
		assert.equal(unavailable.answer?.ok === false && unavailable.answer.forNow, true);
		assert.equal(unavailable.task, undefined);
		for (const state of ["waiting", "revoked", "gone_back"] as const) {
			const task = through(start);
			const result = tick(task, start, { ...link, state });
			assert.strictEqual(result.task, task);
			assert.equal(result.answer?.ok === false && result.answer.code, state);
		}
		assert.equal(tick(through(start), stop, link, 200).answer?.ok, true);
	});

	it("T8 keeps the in-flight id and answer marker after a restart and fails if placement cannot be known", () => {
		const before = structuredClone(through(start, input, making, made, placing));
		assert.deepEqual(nextWork(before), {
			kind: "place",
			input: { id: taskId, text: "first", digest: "first", phase: "placing", answeredAt: 80 },
		});
		assert.strictEqual(tick(before, { ...placing, answeredAt: 90 }).task, before);
		const result = tick(before, unknown);
		assert.deepEqual(result.reports, []);
		assert.deepEqual(result.next, { kind: "stop-session", scope: "all" });
		const cleaned = tick(result.task, stopDone);
		assert.deepEqual(cleaned.reports, [
			{
				kind: "failed",
				number: 1,
				id: id(101),
				task: taskId,
				at: now,
				reason: "unclear",
				cutShort: [taskId],
				dropped: [followUp],
				handedOn: 0,
			},
		]);
		assert.deepEqual(tick(result.task, { ...stopDone, unplaced: taskId }).reports, cleaned.reports);
		assert.equal(tick(cleaned.task, placed).task?.state, "failed");
	});

	it("T12 numbers the reports per link and T17 cuts at the wire byte limit", () => {
		const moving = through(start, making, made, placing, placed);
		const answer = "\u{1f600}".repeat(ANSWER_MAX_BYTES);
		const report = tick(
			moving,
			{ ...rest, outcome: { kind: "answer", text: answer } },
			{ ...link, nextReportNumber: 12 },
			123,
		).reports[0];
		assert.ok(report?.kind === "ended" && "answer" in report);
		assert.deepEqual(
			{ number: report.number, id: report.id, at: report.at, cut: report.cut },
			{ number: 12, id: id(112), at: 123, cut: true },
		);
		assert.ok(sizeOf(report.answer) <= ANSWER_MAX_BYTES && sizeOf(`${report.answer}\u{1f600}`) > ANSWER_MAX_BYTES);
		readAnswer("reports", { ok: true, reports: [report], terms: link.terms });
	});

	it("T18 blocks placement from the moment a stop is recorded and reports it after local work stops", () => {
		const inFlight = through(start, input, making, made, placing);
		const stopping = tick(inFlight, stop);
		assert.equal(stopping.answer?.ok, true);
		assert.deepEqual(stopping.reports, []);
		assert.deepEqual(stopping.next, { kind: "stop-session", scope: "all" });
		assert.strictEqual(tick(stopping.task, placing).task, stopping.task);
		assert.strictEqual(tick(stopping.task, stop).task, stopping.task);
		const confirmed = tick(stopping.task, placed);
		const result = tick(confirmed.task, stopDone);
		assert.deepEqual(result.reports, [
			{
				kind: "stopped",
				number: 1,
				id: id(101),
				task: taskId,
				at: now,
				by: "caller",
				cutShort: [taskId],
				dropped: [followUp],
				handedOn: 0,
			},
		]);
		assert.deepEqual(result.next, { kind: "nothing" });
		const unplaced = tick(stopping.task, { ...stopDone, unplaced: taskId });
		assert.deepEqual(unplaced.reports, [{ ...result.reports[0], cutShort: [], dropped: [taskId, followUp] }]);
		const early = tick(undefined, stop);
		assert.equal(early.reports[0]?.kind, "stopped");
		assert.equal(tick(early.task, start).answer?.ok, false);
		assert.deepEqual(tick(early.task, start).next, { kind: "nothing" });
	});

	it("T19 stops after failure and settles handed-on work once, including transitive counts", () => {
		const moving = through(start, making, made, placing, placed, handedOn);
		const result = tick(moving, { ...rest, outcome: { kind: "error", reason: "error" } });
		assert.deepEqual(result.next, { kind: "stop-session", scope: "all" });
		assert.deepEqual(result.reports, []);
		const localDone = tick(result.task, stopDone);
		assert.equal(localDone.reports[0]?.kind === "failed" && localDone.reports[0].handedOn, 2);
		assert.deepEqual(localDone.next, { kind: "wait" });
		const onePending = tick(localDone.task, { op: "handed-on", tasks: { a: { left: 3 }, b: "pending" } });
		assert.deepEqual(onePending.reports, []);
		const settledEvent: ReceiverEvent = { op: "handed-on", tasks: { b: "lost" } };
		const settled = tick(onePending.task, settledEvent, { ...link, nextReportNumber: 2 });
		assert.deepEqual(settled.reports, [
			{ kind: "handed-on-settled", number: 2, id: id(102), task: taskId, at: now, left: 2 },
		]);
		assert.deepEqual(settled.next, { kind: "nothing" });
		assert.strictEqual(tick(settled.task, settledEvent).task, settled.task);
		const alreadyLost = through(
			start,
			making,
			made,
			placing,
			placed,
			{ op: "handed-on", tasks: { a: { left: 3 } } },
			stop,
		);
		assert.deepEqual(
			tick(alreadyLost, stopDone).reports.map((report) => [report.kind, report.number, report.id]),
			[
				["stopped", 1, id(101)],
				["handed-on-settled", 2, id(102)],
			],
		);
	});

	it("T18 stops while a session is being made and ignores a late session-made event", () => {
		const creating = through(start, making);
		const result = tick(creating, stop);
		assert.deepEqual(result.reports, [
			{
				kind: "stopped",
				number: 1,
				id: id(101),
				at: now,
				task: taskId,
				by: "caller",
				cutShort: [],
				dropped: [taskId],
				handedOn: 0,
			},
		]);
		assert.deepEqual(result.next, { kind: "nothing" });
		const late = tick(result.task, made);
		assert.strictEqual(late.task, result.task);
		assert.deepEqual(late.reports, []);
		assert.deepEqual(late.next, { kind: "nothing" });
	});

	it("T21 leaves the session and its helpers running after writing, and stops all work for other takeovers", () => {
		const working = through(start, input, making, made, placing, placed, handedOn);
		const writing = tick(working, written);
		assert.equal(writing.reports[0]?.kind === "stopped" && writing.reports[0].by, "receiver");
		assert.deepEqual(writing.next, { kind: "stop-session", scope: "handed-on" });
		assert.deepEqual(tick(writing.task, rest).reports, []);
		for (const cause of ["stopped", "archived", "removed"] as const) {
			const taking = tick(working, { op: "taken-over", cause });
			assert.deepEqual(taking.next, { kind: "stop-session", scope: "all" });
			assert.deepEqual(taking.reports, []);
			assert.equal(tick(taking.task, stopDone).reports[0]?.kind, "stopped");
		}
		const beforePlacement = through(start, making, made, placing);
		const beforeWriting = tick(beforePlacement, { ...written, unplaced: taskId });
		assert.deepEqual(beforeWriting.reports, [
			{
				kind: "stopped",
				number: 1,
				id: id(101),
				task: taskId,
				at: now,
				by: "receiver",
				cutShort: [],
				dropped: [taskId],
				handedOn: 0,
			},
		]);
	});

	it("T22 keeps a recorded answer, a failure and a stop in report order", () => {
		const moving = through(start, making, made, placing, placed);
		const answered = tick(moving, rest);
		const asked = tick(answered.task, stop);
		assert.deepEqual(asked.reports, []);
		const stopping = tick(asked.task, stopDone, { ...link, nextReportNumber: 2 });
		assert.deepEqual(
			[...answered.reports, ...stopping.reports].map((report) => [report.kind, report.number]),
			[
				["ended", 1],
				["stopped", 2],
			],
		);
		const failure = tick(moving, { ...rest, outcome: { kind: "error", reason: "error" } });
		const stopWhileFailing = tick(failure.task, stop);
		assert.equal(stopWhileFailing.answer?.ok, true);
		const broken = tick(stopWhileFailing.task, stopDone);
		assert.equal(broken.reports[0]?.kind, "failed");
		const stopped = tick(broken.task, stop);
		assert.equal(stopped.task?.state, "failed");
		assert.deepEqual(stopped.reports, []);
		assert.deepEqual(stopped.answer, { ok: true, recorded: true, terms: link.terms });
		assert.strictEqual(tick(stopped.task, stop).task, stopped.task);
		const refused = tick(undefined, start, link, 200);
		const refusedStop = tick(refused.task, stop);
		assert.deepEqual(refusedStop.answer, { ok: true, outcome: "refused", reason: "expired", terms: link.terms });
		assert.strictEqual(refusedStop.task, refused.task);
	});

	it("T21 and T22 preserve a recorded end when writing takes over the session", () => {
		const working = through(start, making, made, placing, placed, handedOn);
		const stopping = tick(working, stop);
		const taken = tick(stopping.task, written);
		assert.deepEqual(taken.reports, [
			{
				kind: "stopped",
				number: 1,
				id: id(101),
				at: now,
				task: taskId,
				by: "caller",
				cutShort: [taskId],
				dropped: [],
				handedOn: 2,
			},
		]);
		assert.deepEqual(taken.next, { kind: "stop-session", scope: "handed-on" });
		const failing = tick(working, { ...rest, outcome: { kind: "error", reason: "error" } });
		const takenAfterFailure = tick(failing.task, written);
		assert.deepEqual(takenAfterFailure.reports, [
			{
				kind: "failed",
				number: 1,
				id: id(101),
				at: now,
				task: taskId,
				reason: "error",
				cutShort: [taskId],
				dropped: [],
				handedOn: 2,
			},
		]);
		assert.deepEqual(takenAfterFailure.next, { kind: "stop-session", scope: "handed-on" });
	});
});
