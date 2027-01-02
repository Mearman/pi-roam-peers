import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyReports as applyReportAnswer,
	type CallerEvent,
	type CallerTask,
	nextReports,
	nextToSend,
	shouldRepeatStop,
	startTask,
	step,
} from "../src/core/caller-task.ts";
import { DEFAULT_LIMITS, TEXT_MAX_BYTES, WAIT_MAX_MS } from "../src/core/limits.ts";
import { type Report, type Request, sizeOf, VERSION } from "../src/core/wire.ts";

const TASK = "00000000-0000-0000-0000-000000000001";
const FIRST = "00000000-0000-0000-0000-000000000002";
const SECOND = "00000000-0000-0000-0000-000000000003";
const STOP = "00000000-0000-0000-0000-000000000004";
const OTHER_TASK = "00000000-0000-0000-0000-000000000005";

const start: Extract<Request, { op: "start" }> = {
	op: "start",
	task: TASK,
	text: "start",
	crossed: 1,
	asker: "Caller",
};
const first: Extract<Request, { op: "input" }> = { op: "input", task: TASK, input: FIRST, text: "first follow-up" };
const second: Extract<Request, { op: "input" }> = { op: "input", task: TASK, input: SECOND, text: "second follow-up" };
const stop: Extract<Request, { op: "stop" }> = { op: "stop", task: TASK };
const stopAsked: CallerEvent = { kind: "stop-asked", id: STOP, asker: "administrator" };
const stopRecorded: CallerEvent = { kind: "stop-confirmed", result: { recorded: true } };
const confirmed: CallerEvent = { kind: "confirmed", input: TASK };
const localTime = 750;
const terms = { limits: DEFAULT_LIMITS, expiresAt: 1_000, revision: 1, versions: [VERSION] };

function head(number: number, task = TASK): Pick<Report, "number" | "id" | "task" | "at"> {
	return { number, id: `a0000000-0000-0000-0000-${String(number).padStart(12, "0")}`, task, at: number };
}

const accepted: Report = { kind: "accepted", ...head(1) };
const answered: Report = { kind: "ended", ...head(2), input: TASK, answer: "an answer", cut: false };
const stopped: Report = { kind: "stopped", ...head(3), by: "receiver", cutShort: [], dropped: [], handedOn: 0 };
const failed: Report = { kind: "failed", ...head(3), reason: "error", cutShort: [], dropped: [], handedOn: 0 };

function waiting(): CallerTask {
	return startTask(start, "starter");
}

function advance(task: CallerTask, ...events: CallerEvent[]): CallerTask {
	return events.reduce((current, event) => step(current, event, localTime).task, task);
}

function report(value: Report): CallerEvent {
	return { kind: "report", report: value };
}

function applyReports(
	tasks: ReadonlyMap<string, CallerTask>,
	after: Extract<Request, { op: "reports" }>["after"],
	reports: Report[],
	now: number,
): ReturnType<typeof applyReportAnswer> {
	return applyReportAnswer(tasks, after, { ok: true, terms, reports }, now);
}

function withFollowUps(): CallerTask {
	return advance(
		waiting(),
		{ kind: "input-asked", request: first, asker: "first asker" },
		{ kind: "input-asked", request: second, asker: "second asker" },
	);
}

describe("recording and choosing what to send", () => {
	it("T6 T10 keeps the original ids and contents across retries and restart", () => {
		const task = withFollowUps();
		assert.equal(task.startSent, false);
		assert.deepEqual(nextToSend(task), start);
		const sent = advance(task, { kind: "sent", request: start });
		assert.equal(sent.startSent, true);
		const restarted = structuredClone(sent);
		assert.deepEqual(nextToSend(restarted), start);
		assert.equal(advance(restarted, { kind: "input-asked", request: first, asker: "first asker" }), restarted);
		const stopping = advance(restarted, stopAsked);
		const restartedStopping = structuredClone(stopping);
		assert.equal(advance(restartedStopping, stopAsked), restartedStopping);
		assert.equal(advance(restartedStopping, { ...stopAsked, id: SECOND }), restartedStopping);
		assert.equal(restartedStopping.stop?.id, STOP);
		assert.deepEqual(nextToSend(restartedStopping), stop);
	});

	it("Q7 refuses overlong input before recording it", () => {
		const limit = "\u0000".repeat(TEXT_MAX_BYTES / 6);
		assert.equal(sizeOf(limit), TEXT_MAX_BYTES);
		assert.equal(startTask({ ...start, text: limit }, "starter").inputs[0].request.text, limit);
		const text = `${limit}a`;
		assert.equal(sizeOf(text), TEXT_MAX_BYTES + 1);
		assert.throws(() => startTask({ ...start, text }, "starter"));
		assert.throws(() =>
			advance(waiting(), { kind: "input-asked", request: { ...first, text }, asker: "first asker" }),
		);
	});

	it("T3 T4 T9 T11 sends in order, retries temporary refusals and moves past permanent refusals", () => {
		const queued = withFollowUps();
		const busy: CallerEvent = { kind: "refused", request: start, code: "busy", forNow: true, text: "Try later" };
		assert.equal(advance(queued, busy), queued);
		const running = advance(queued, confirmed);
		assert.deepEqual(nextToSend(running), first);
		assert.deepEqual(nextToSend(advance(running, { ...busy, request: first })), first);
		const later = step(
			running,
			{ kind: "refused", request: first, code: "not_allowed", forNow: false, text: "Denied" },
			localTime,
		);
		assert.equal(later.task.state, "running");
		assert.equal(later.tell[0]?.asker, "first asker");
		assert.deepEqual(nextToSend(later.task), second);
		assert.deepEqual(nextToSend(advance(later.task, { kind: "confirmed", input: SECOND })), undefined);
		assert.equal(
			nextToSend(
				advance(queued, { kind: "refused", request: start, code: "expired", forNow: false, text: "Expired" }),
			),
			undefined,
		);
	});

	it("T4 T11 takes an outcome before the separate answer and preserves the first outcome", () => {
		const response = step(withFollowUps(), report(answered), localTime);
		assert.equal(response.task.state, "answered");
		assert.equal(response.task.confirmed, true);
		assert.deepEqual(nextToSend(response.task), first);
		assert.deepEqual(response.tell, step(withFollowUps(), report(answered), localTime).tell);
		assert.equal(response.tell[0]?.asker, "starter");
		assert.equal(advance(response.task, confirmed), response.task);
		assert.equal(advance(response.task, report(answered)), response.task);
		const late = step(
			response.task,
			{ kind: "refused", request: start, code: "ended", forNow: false, text: "Ended" },
			localTime,
		);
		assert.equal(late.task, response.task);
		assert.deepEqual(late.tell, []);
		assert.equal(late.linkEnd, "gone-back");
	});
});

describe("stopping", () => {
	it("R2 recognises a caller stop missing from this store", () => {
		for (const event of [
			{ kind: "refused", request: start, code: "ended", forNow: false, text: "Already stopped" },
			report({ ...stopped, by: "caller" }),
		] satisfies CallerEvent[]) {
			const task = waiting();
			assert.deepEqual(step(task, event, localTime), { task, tell: [], linkEnd: "gone-back" });
		}
	});
	it("T4 T9 T20 T22 suppresses inputs immediately and records an ordered end, including a late answer", () => {
		const task = advance(withFollowUps(), stopAsked);
		assert.equal(task.state, "stopping");
		assert.deepEqual(
			task.inputs.map((input) => input.phase),
			["waiting", "waiting", "waiting"],
		);
		assert.deepEqual(nextToSend(task), stop);
		assert.equal(shouldRepeatStop(task), false);
		const recorded = structuredClone(advance(task, stopRecorded));
		assert.equal(recorded.state, "stopping");
		assert.deepEqual(nextToSend(recorded), stop);
		assert.equal(shouldRepeatStop(recorded), true);
		const result = applyReports(
			new Map([[TASK, recorded]]),
			undefined,
			[accepted, answered, { ...stopped, by: "caller", cutShort: [FIRST] }],
			localTime,
		);
		const ended = result.tasks.get(TASK);
		assert.equal(ended?.state, "stopped");
		assert.ok(ended);
		assert.equal(nextToSend(ended), undefined);
		assert.equal(shouldRepeatStop(ended), false);
		assert.deepEqual(
			ended.inputs.map((input) => input.phase === "ended" && input.outcome.kind),
			["answered", "cut-short", "dropped"],
		);
		assert.deepEqual(
			result.tell.map((item) => item.asker),
			["starter", "first asker", "second asker", "starter"],
		);
		assert.equal(new Set(result.tell.map((item) => item.id)).size, 4);
	});

	it("T18 T22 settles a start overtaken by its stop only from the report, in either order", () => {
		const task = advance(withFollowUps(), stopAsked);
		const refusal: CallerEvent = {
			kind: "refused",
			request: start,
			code: "ended",
			forNow: false,
			text: "Already stopped",
		};
		assert.deepEqual(step(task, refusal, localTime), { task, tell: [] });
		const end = report({ ...stopped, ...head(1), by: "caller" });
		const result = step(advance(task, refusal), end, localTime);
		assert.equal(result.task.state, "stopped");
		assert.deepEqual(
			result.task.inputs.map((input) => input.phase === "ended" && input.outcome.kind),
			["dropped", "dropped", "dropped"],
		);
		assert.deepEqual(step(result.task, refusal, localTime), { task: result.task, tell: [] });
	});

	it("T22 settles a start refused for good for a reason other than its stop", () => {
		const task = advance(withFollowUps(), stopAsked);
		const refused = advance(task, {
			kind: "refused",
			request: start,
			code: "expired",
			forNow: false,
			text: "Expired",
		});
		assert.equal(refused.state, "refused");
		assert.deepEqual(
			refused.inputs.map((input) => input.phase === "ended" && input.outcome.kind),
			["refused", "dropped", "dropped"],
		);
	});

	it("T4 T8 tells a cut-short input's asker when the receiver could not tell if it ran", () => {
		const task = advance(withFollowUps(), confirmed, report(answered));
		const failure = report({ ...failed, cutShort: [FIRST], reason: "unclear" });
		const result = step(task, failure, localTime);
		assert.deepEqual(result.tell[0], {
			kind: "input",
			id: `input:${TASK}:${FIRST}`,
			task: TASK,
			input: FIRST,
			asker: "first asker",
			outcome: { kind: "cut-short", reason: "unclear" },
		});
	});

	it("T9 T20 T22 still obtains a stop receipt after an end was reported first", () => {
		const task = advance(waiting(), stopAsked, report(failed));
		assert.equal(task.state, "failed");
		assert.deepEqual(nextToSend(task), stop);
		const received = advance(task, stopRecorded);
		assert.equal(received.state, "failed");
		assert.equal(nextToSend(received), undefined);
	});

	it("T4 T22 handles both stop answers without reports and drops unsent inputs", () => {
		const task = advance(withFollowUps(), stopAsked);
		const cases: Extract<CallerEvent, { kind: "stop-confirmed" }>["result"][] = [
			{ outcome: "stopped" },
			{ outcome: "refused", reason: "expired" },
		];
		for (const result of cases) {
			assert.ok("outcome" in result);
			const ended = step(task, { kind: "stop-confirmed", result }, localTime).task;
			assert.equal(ended.state, result.outcome);
			assert.equal(nextToSend(ended), undefined);
			assert.deepEqual(step(ended, { kind: "stop-confirmed", result }, localTime), { task: ended, tell: [] });
			assert.deepEqual(
				ended.inputs.map((input) => input.phase === "ended" && input.outcome.kind),
				[result.outcome === "refused" ? "refused" : "dropped", "dropped", "dropped"],
			);
		}
	});
});

describe("reports and link failure", () => {
	it("R2 treats a report for a refused start as evidence that the refusal was lost", () => {
		const task = advance(waiting(), {
			kind: "refused",
			request: start,
			code: "expired",
			forNow: false,
			text: "Expired",
		});
		assert.equal(task.state, "refused");
		for (const value of [
			accepted,
			answered,
			stopped,
			failed,
			{ ...head(4), kind: "handed-on-settled", left: 0 },
		] satisfies Report[]) {
			assert.deepEqual(step(task, report(value), localTime), { task, tell: [], linkEnd: "gone-back" });
		}
	});
	it("R2 keeps a follow-up's refusal when a report says the receiver worked on it", () => {
		const task = advance(withFollowUps(), confirmed, {
			kind: "refused",
			request: first,
			code: "expired",
			forNow: false,
			text: "Expired",
		});
		for (const value of [
			{ ...answered, input: FIRST },
			{ ...failed, cutShort: [FIRST] },
			{ ...stopped, dropped: [FIRST] },
		] satisfies Report[]) {
			assert.deepEqual(step(task, report(value), localTime), { task, tell: [], linkEnd: "gone-back" });
		}
		const tasks = new Map([[TASK, task]]);
		const after = { number: accepted.number, id: accepted.id };
		assert.deepEqual(applyReports(tasks, after, [{ ...answered, input: FIRST }], localTime), {
			tasks,
			after,
			reports: [],
			tell: [],
			linkEnd: "gone-back",
		});
	});
	it("T13 T14 uses the stored cursor after restarting and immediately follows an empty page", () => {
		const tasks = new Map([[TASK, waiting()]]);
		assert.deepEqual(nextReports(tasks.values(), undefined, false), { op: "reports", wait: WAIT_MAX_MS });
		assert.equal(nextReports(tasks.values(), undefined, true), undefined);
		const firstPage = applyReports(tasks, undefined, [accepted, answered], localTime);
		const restarted = structuredClone(firstPage);
		const cursor = { number: answered.number, id: answered.id };
		assert.deepEqual(restarted.after, cursor);
		const next = { op: "reports", wait: WAIT_MAX_MS, after: cursor };
		assert.deepEqual(nextReports(restarted.tasks.values(), restarted.after, false), next);
		const duplicate = applyReports(restarted.tasks, restarted.after, [accepted, answered], localTime);
		assert.deepEqual(duplicate.tell, []);
		assert.deepEqual(duplicate.reports, []);
		const empty = applyReports(restarted.tasks, restarted.after, [], localTime);
		assert.deepEqual(nextReports(empty.tasks.values(), empty.after, false), next);
		assert.deepEqual(applyReports(empty.tasks, empty.after, [answered, stopped], localTime).reports, [stopped]);
		assert.throws(() => applyReports(tasks, undefined, [answered], localTime), /report/);
	});

	it("T14 T19 T20 follows a terminal task until its handed-on work is settled", () => {
		const tasks = new Map([[TASK, waiting()]]);
		const firstPage = applyReports(tasks, undefined, [{ ...stopped, ...head(1), handedOn: 2 }], localTime);
		assert.equal(firstPage.tasks.get(TASK)?.state, "stopped");
		assert.deepEqual(firstPage.tasks.get(TASK)?.handedOn, { pending: 2, at: localTime });
		assert.equal(nextReports(firstPage.tasks.values(), firstPage.after, false)?.op, "reports");
		assert.equal(nextReports(firstPage.tasks.values(), firstPage.after, true), undefined);
		const settled: Report = { kind: "handed-on-settled", ...head(2), left: 1 };
		const last = applyReports(firstPage.tasks, firstPage.after, [settled], localTime + 1);
		assert.deepEqual(last.tasks.get(TASK)?.handedOn, { left: 1, at: localTime + 1 });
		assert.equal(nextReports(last.tasks.values(), last.after, false), undefined);
	});

	it("L8 T14 pauses polling during closing and loses live tasks when the closing ends", () => {
		const task = advance(waiting(), confirmed);
		assert.equal(nextReports([task], undefined, true), undefined);
		assert.equal(task.state, "running");
		for (const reason of ["closed", "given-up"] as const) {
			const ended = advance(task, { kind: "link-ended", reason });
			assert.equal(ended.state, "lost");
			assert.equal(ended.linkEnd, reason);
		}
	});

	it("R2 detects an unknown task, an unknown input or a changed cursor", () => {
		const tasks = new Map([[TASK, waiting()]]);
		const invalid: Report[] = [
			{ kind: "accepted", ...head(1, OTHER_TASK) },
			{ kind: "ended", ...head(1), input: FIRST, silent: true },
			{ ...stopped, ...head(1), cutShort: [FIRST] },
			{ ...failed, ...head(1), dropped: [SECOND] },
		];
		for (const bad of invalid) {
			const result = applyReports(tasks, undefined, [bad], localTime);
			assert.equal(result.linkEnd, "gone-back");
			assert.deepEqual(result.reports, []);
			assert.equal(result.tasks, tasks);
		}
		const page = applyReports(tasks, undefined, [accepted], localTime);
		assert.equal(applyReports(page.tasks, page.after, [{ ...accepted, id: FIRST }], localTime).linkEnd, "gone-back");
	});

	it("R2 recognises the receiver losing a confirmed task and the wire gone_back refusal", () => {
		const task = advance(withFollowUps(), confirmed);
		assert.equal(
			step(
				task,
				{ kind: "refused", request: first, code: "unknown_task", forNow: false, text: "Unknown" },
				localTime,
			).linkEnd,
			"gone-back",
		);
		assert.equal(
			step(
				waiting(),
				{ kind: "refused", request: start, code: "gone_back", forNow: false, text: "Old records" },
				localTime,
			).linkEnd,
			"gone-back",
		);
		const refusal = { ok: false, code: "gone_back", forNow: false, text: "Old records", terms } satisfies Parameters<
			typeof applyReportAnswer
		>[2];
		assert.equal(applyReportAnswer(new Map([[TASK, task]]), undefined, refusal, localTime).linkEnd, "gone-back");
		const stopping = advance(task, stopAsked);
		const unknownOnFullLink: CallerEvent = { kind: "stop-confirmed", result: { outcome: "stopped" } };
		assert.equal(step(stopping, unknownOnFullLink, localTime).linkEnd, "gone-back");
		const stopAlreadyRecorded = advance(waiting(), stopAsked, stopRecorded);
		assert.equal(step(stopAlreadyRecorded, unknownOnFullLink, localTime).linkEnd, "gone-back");
		const refusedAfterReceipt = step(
			stopAlreadyRecorded,
			{ kind: "stop-confirmed", result: { outcome: "refused", reason: "expired" } },
			localTime,
		);
		assert.deepEqual(refusedAfterReceipt, { task: stopAlreadyRecorded, tell: [], linkEnd: "gone-back" });
	});

	it("Q6 R1 R2 loses only work still unknown on an authorised link end and preserves first outcomes", () => {
		const task = advance(withFollowUps(), report(answered));
		const noAnswer = step(task, { kind: "no-answer" }, localTime);
		assert.equal(noAnswer.task, task);
		assert.deepEqual(noAnswer.tell, []);
		for (const reason of ["revoked", "given-up", "restored", "gone-back"] satisfies Extract<
			CallerEvent,
			{ kind: "link-ended" }
		>["reason"][]) {
			const lost = step(task, { kind: "link-ended", reason }, localTime);
			assert.equal(lost.task.state, "lost");
			assert.equal(lost.task.linkEnd, reason);
			assert.deepEqual(
				lost.task.inputs.map((input) => input.phase === "ended" && input.outcome.kind),
				["answered", "lost", "lost"],
			);
			assert.equal(nextToSend(lost.task), undefined);
		}
	});
});

describe("state and event table", () => {
	const startRefused: CallerEvent = {
		kind: "refused",
		request: start,
		code: "expired",
		forNow: false,
		text: "Expired",
	};
	const rows: {
		state: CallerTask["state"];
		setup: CallerEvent[];
		confirmed: CallerTask["state"];
		answer: CallerTask["state"];
		stopAsked: CallerTask["state"];
		failed: CallerTask["state"];
		linkEnded: CallerTask["state"];
	}[] = [
		{
			state: "waiting",
			setup: [],
			confirmed: "running",
			answer: "answered",
			stopAsked: "stopping",
			failed: "failed",
			linkEnded: "lost",
		},
		{
			state: "running",
			setup: [confirmed],
			confirmed: "running",
			answer: "answered",
			stopAsked: "stopping",
			failed: "failed",
			linkEnded: "lost",
		},
		{
			state: "answered",
			setup: [report(answered)],
			confirmed: "answered",
			answer: "answered",
			stopAsked: "stopping",
			failed: "failed",
			linkEnded: "lost",
		},
		{
			state: "stopping",
			setup: [stopAsked],
			confirmed: "stopping",
			answer: "stopping",
			stopAsked: "stopping",
			failed: "failed",
			linkEnded: "lost",
		},
		{
			state: "failed",
			setup: [report(failed)],
			confirmed: "failed",
			answer: "failed",
			stopAsked: "failed",
			failed: "failed",
			linkEnded: "failed",
		},
		{
			state: "stopped",
			setup: [report(stopped)],
			confirmed: "stopped",
			answer: "stopped",
			stopAsked: "stopped",
			failed: "stopped",
			linkEnded: "stopped",
		},
		{
			state: "refused",
			setup: [startRefused],
			confirmed: "refused",
			answer: "refused",
			stopAsked: "refused",
			failed: "refused",
			linkEnded: "refused",
		},
		{
			state: "lost",
			setup: [{ kind: "link-ended", reason: "restored" }],
			confirmed: "lost",
			answer: "lost",
			stopAsked: "lost",
			failed: "lost",
			linkEnded: "lost",
		},
	];
	for (const row of rows) {
		it(`Q6 T2 T4 T6 T20 ${row.state}: asks, sends, answers, reports and link end`, () => {
			const task = advance(waiting(), ...row.setup);
			assert.equal(task.state, row.state);
			assert.equal(advance(task, { kind: "no-answer" }), task);
			assert.equal(advance(task, { kind: "sent", request: start }).state, row.state);
			assert.equal(
				advance(task, { kind: "refused", request: start, code: "busy", forNow: true, text: "Try later" }),
				task,
			);
			const refusalState = row.state === "waiting" || row.state === "stopping" ? "refused" : row.state;
			assert.equal(advance(task, startRefused).state, refusalState);
			const followUp: CallerEvent = { kind: "input-asked", request: first, asker: "first asker" };
			if (row.state === "waiting" || row.state === "running" || row.state === "answered" || row.state === "lost") {
				assert.equal(advance(task, followUp).state, row.state);
			} else {
				assert.throws(() => advance(task, followUp), /new input/);
			}
			if (row.state === "stopping") {
				assert.equal(advance(task, stopRecorded).state, row.state);
			} else if (row.state === "lost") {
				assert.equal(advance(task, stopRecorded), task);
			} else {
				assert.throws(() => advance(task, stopRecorded), /unrecorded stop/);
			}
			assert.equal(advance(task, confirmed).state, row.confirmed);
			assert.equal(advance(task, report(answered)).state, row.answer);
			assert.equal(advance(task, stopAsked).state, row.stopAsked);
			assert.equal(advance(task, report(failed)).state, row.failed);
			assert.equal(advance(task, { kind: "link-ended", reason: "gone-back" }).state, row.linkEnded);
		});
	}
});
