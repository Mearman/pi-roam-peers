import { WAIT_MAX_MS } from "./limits.ts";
import { type Answer, type Report, type Request, readRequest } from "./wire.ts";

type Start = Extract<Request, { op: "start" }>;
type FollowUp = Extract<Request, { op: "input" }>;
type Stop = Extract<Request, { op: "stop" }>;
type Reports = Extract<Request, { op: "reports" }>;
type TaskRequest = Start | FollowUp | Stop;
type PermanentRefusal = Extract<Answer, { ok: false; forNow: false }>;
type Refusal =
	| Pick<Extract<Answer, { ok: false; forNow: true }>, "code" | "text" | "forNow">
	| Pick<PermanentRefusal, "code" | "text" | "forNow">;
type StopAnswer = Extract<Answer<"stop">, { ok: true }>;
type StopResult =
	| Pick<Extract<StopAnswer, { recorded: true }>, "recorded">
	| Pick<Extract<StopAnswer, { outcome: "refused" }>, "outcome" | "reason">
	| Pick<Extract<StopAnswer, { outcome: "stopped" }>, "outcome">;

type Refused = { kind: "refused"; code: PermanentRefusal["code"]; text?: string };
type EndedInput = Extract<Report, { kind: "ended" }>;
type FailureReason = Extract<Report, { kind: "failed" }>["reason"];

/** The first outcome recorded for an input (T4). */
export type InputOutcome =
	| { kind: "answered"; report: EndedInput }
	| Refused
	| { kind: "cut-short"; reason?: FailureReason }
	| { kind: "dropped" | "lost" };

type InputRecord = { id: string; request: Start | FollowUp; asker: string };
type CallerInput = InputRecord & ({ phase: "waiting" | "accepted" } | { phase: "ended"; outcome: InputOutcome });

type StopRecord = { id: string; asker: string } & (
	| { phase: "waiting" | "recorded" | "settled" }
	| { phase: "refused"; refusal: Refusal }
);

/** Why this link no longer carries tasks. The caller applies the same reason to every task of that link. */
export type LinkEnd = "closed" | "revoked" | "given-up" | "restored" | "gone-back";

type TaskEnd =
	| { state: "failed"; reason: FailureReason }
	| { state: "stopped"; by: Extract<Report, { kind: "stopped" }>["by"] }
	| { state: "refused"; refusal: Refused }
	| { state: "lost"; reason: LinkEnd };

type TaskRecord = {
	id: string;
	asker: string;
	confirmed: boolean;
	startSent: boolean;
	/** Starts with the start itself, followed by requests in the order they were recorded. */
	inputs: readonly [CallerInput, ...CallerInput[]];
	stop?: StopRecord;
	handedOn?: { pending: number; at: number } | { left: number; at: number };
	linkEnd?: LinkEnd;
};

/** The caller's durable record of a task. Persist a step's record and its notices together before acting on them. */
export type CallerTask = TaskRecord & ({ state: "waiting" | "running" | "answered" | "stopping" } | TaskEnd);

/** A local ask or attempt, a verified answer or report, or a link decision. Failed authentication is `no-answer`. */
export type CallerEvent =
	| { kind: "input-asked"; request: FollowUp; asker: string }
	| { kind: "sent"; request: TaskRequest }
	| { kind: "no-answer" }
	| { kind: "confirmed"; input: string }
	| ({ kind: "refused"; request: TaskRequest } & Refusal)
	| { kind: "report"; report: Report }
	| { kind: "stop-asked"; id: string; asker: string }
	| { kind: "stop-confirmed"; result: StopResult }
	| { kind: "link-ended"; reason: LinkEnd };

/** A notice for an input's asker or the task's starter, with an id stable within this link for delivery (T15). */
export type Notice = { id: string; asker: string; task: string } & (
	| { kind: "input"; input: string; outcome: InputOutcome }
	| { kind: "task"; end: TaskEnd }
);

/** The durable notice id for an input outcome. */
export function inputNoticeId(task: string, input: string): string {
	return `input:${task}:${input}`;
}

/** The durable notice id for a task's terminal outcome. */
export function taskNoticeId(task: string): string {
	return `task:${task}`;
}

type Change = { task: CallerTask; tell: readonly Notice[]; linkEnd?: LinkEnd };

/** Make the record for a new start. The caller upserts by `request.task` and uses the existing record on a repeated ask (T6, T10). Invalid wire content throws before recording (Q7). */
export function startTask(request: Start, asker: string): CallerTask {
	readRequest(request);
	return {
		id: request.task,
		asker,
		state: "waiting",
		confirmed: false,
		startSent: false,
		inputs: [{ id: request.task, request, asker, phase: "waiting" }],
	};
}

function hasEnded(task: CallerTask): task is TaskRecord & TaskEnd {
	return task.state === "failed" || task.state === "stopped" || task.state === "refused" || task.state === "lost";
}

function stateOf(task: CallerTask): CallerTask {
	if (hasEnded(task)) return task;
	if (task.stop !== undefined) return { ...task, state: "stopping" };
	if (!task.confirmed) return { ...task, state: "waiting" };
	const running = task.inputs.some((input) => input.phase === "accepted");
	return { ...task, state: running ? "running" : "answered" };
}

function mapInputs(
	[initial, ...followUps]: CallerTask["inputs"],
	change: (input: CallerInput) => CallerInput,
): CallerTask["inputs"] {
	return [change(initial), ...followUps.map(change)];
}

function unchanged(task: CallerTask): Change {
	return { task, tell: [] };
}

/** The durable notice id for the outcome of one input. */
export function inputNoticeId(task: string, input: string): string {
	return `input:${task}:${input}`;
}

function settleInput(task: CallerTask, input: CallerInput, outcome: InputOutcome, tell: Notice[]): CallerInput {
	if (input.phase === "ended") return input;
	tell.push({
		kind: "input",
		id: inputNoticeId(task.id, input.id),
		task: task.id,
		input: input.id,
		asker: input.asker,
		outcome,
	});
	return { ...input, phase: "ended", outcome };
}

function finish(task: CallerTask, end: TaskEnd, outcomeFor: (input: CallerInput) => InputOutcome): Change {
	const tell: Notice[] = [];
	const inputs = mapInputs(task.inputs, (input) => settleInput(task, input, outcomeFor(input), tell));
	tell.push({ kind: "task", id: taskNoticeId(task.id), task: task.id, asker: task.asker, end });
	return { task: { ...task, ...end, inputs }, tell };
}

function confirmInput(task: CallerTask, id: string): Change {
	const input = task.inputs.find((entry) => entry.id === id);
	if (input === undefined) throw new Error("Confirmation for an unrecorded input");
	if (hasEnded(task) || input.phase !== "waiting") return unchanged(task);
	const inputs = mapInputs(task.inputs, (entry) => (entry === input ? { ...entry, phase: "accepted" } : entry));
	return unchanged(stateOf({ ...task, confirmed: true, inputs }));
}

function refuseInput(task: CallerTask, id: string, refusal: Refused): Change {
	const input = task.inputs.find((entry) => entry.id === id);
	if (input === undefined) throw new Error("Refusal for an unrecorded input");
	const accepted =
		input.phase === "accepted" ||
		(input.phase === "ended" && (input.outcome.kind === "answered" || input.outcome.kind === "cut-short"));
	if (accepted) return { ...unchanged(task), linkEnd: "gone-back" };
	if (hasEnded(task) || input.phase === "ended") return unchanged(task);
	if (id === task.id) {
		return finish(task, { state: "refused", refusal }, (entry) => (entry === input ? refusal : { kind: "dropped" }));
	}
	const tell: Notice[] = [];
	const inputs = mapInputs(task.inputs, (entry) =>
		entry === input ? settleInput(task, entry, refusal, tell) : entry,
	);
	return { task: { ...task, inputs }, tell };
}

function refuse(task: CallerTask, event: Extract<CallerEvent, { kind: "refused" }>): Change {
	const { request, code, text, forNow } = event;
	const linkEnd = refusedLink(code);
	if (linkEnd !== undefined) return { ...unchanged(task), linkEnd };
	if (code === "unknown_task" && task.confirmed) {
		return { ...unchanged(task), linkEnd: "gone-back" };
	}
	if (request.op === "start" && code === "ended") {
		// The stop overtook the start. Only the stop's report settles the task and its inputs (T18, T22).
		return task.stop === undefined ? { ...unchanged(task), linkEnd: "gone-back" } : unchanged(task);
	}
	if (forNow) return unchanged(task);
	if (request.op === "stop") {
		if (task.stop?.phase !== "waiting") return unchanged(task);
		return unchanged({ ...task, stop: { ...task.stop, phase: "refused", refusal: { code, text, forNow } } });
	}
	return refuseInput(task, request.op === "start" ? request.task : request.input, { kind: "refused", code, text });
}

function refusedLink(code: Refusal["code"]): LinkEnd | undefined {
	if (code === "revoked") return "revoked";
	if (code === "gone_back") return "gone-back";
	return undefined;
}

function wasRefused(input: CallerInput): boolean {
	return input.phase === "ended" && input.outcome.kind === "refused";
}

function confirmStop(task: CallerTask, result: StopResult): Change {
	if (task.stop === undefined) throw new Error("Confirmation for an unrecorded stop");
	if ("outcome" in result && (task.confirmed || task.handedOn !== undefined || task.stop.phase === "recorded")) {
		// Both exceptional answers require a task the receiver never accepted and for which it has no stop report (T22).
		return { ...unchanged(task), linkEnd: "gone-back" };
	}
	if (task.stop.phase === "recorded" || task.stop.phase === "settled") return unchanged(task);
	const phase = "recorded" in result ? "recorded" : "settled";
	const recorded: CallerTask = { ...task, stop: { ...task.stop, phase } };
	if ("recorded" in result || hasEnded(task)) return unchanged(recorded);
	if (result.outcome === "stopped") {
		return finish(recorded, { state: "stopped", by: "caller" }, () => ({ kind: "dropped" }));
	}
	const refusal: Refused = { kind: "refused", code: result.reason };
	return finish(recorded, { state: "refused", refusal }, (input) =>
		input.id === task.id ? refusal : { kind: "dropped" },
	);
}

function applyReport(task: CallerTask, report: Report, now: number): Change {
	// A refused start never has a report, including when the receiver gets a stop for it.
	if (report.task !== task.id || task.state === "refused") return { ...unchanged(task), linkEnd: "gone-back" };

	switch (report.kind) {
		case "accepted":
			if (wasRefused(task.inputs[0])) return { ...unchanged(task), linkEnd: "gone-back" };
			return confirmInput(task, task.id);
		case "ended": {
			const input = task.inputs.find((entry) => entry.id === report.input);
			if (input === undefined || wasRefused(input)) return { ...unchanged(task), linkEnd: "gone-back" };
			if (hasEnded(task) || input.phase === "ended") return unchanged(task);
			const tell: Notice[] = [];
			const inputs = mapInputs(task.inputs, (entry) =>
				entry === input ? settleInput(task, entry, { kind: "answered", report }, tell) : entry,
			);
			return { task: stateOf({ ...task, confirmed: true, inputs }), tell };
		}
		case "failed":
		case "stopped": {
			if (report.kind === "stopped" && report.by === "caller" && task.stop === undefined) {
				return { ...unchanged(task), linkEnd: "gone-back" };
			}
			const cutShort = new Set(report.cutShort);
			const known = new Set<string>();
			for (const input of task.inputs) if (!wasRefused(input)) known.add(input.id);
			if (report.cutShort.some((id) => !known.has(id)) || report.dropped.some((id) => !known.has(id))) {
				return { ...unchanged(task), linkEnd: "gone-back" };
			}
			if (hasEnded(task)) return unchanged(task);
			const end: TaskEnd =
				report.kind === "failed" ? { state: "failed", reason: report.reason } : { state: "stopped", by: report.by };
			return finish({ ...task, handedOn: { pending: report.handedOn, at: now } }, end, (input) => {
				if (!cutShort.has(input.id)) return { kind: "dropped" };
				return report.kind === "failed" ? { kind: "cut-short", reason: report.reason } : { kind: "cut-short" };
			});
		}
		case "handed-on-settled":
			if (task.handedOn === undefined || "left" in task.handedOn) return unchanged(task);
			return unchanged({ ...task, handedOn: { left: report.left, at: now } });
	}
}

/**
 * Reduce one event using the supplied local time. A link-end signal asks the caller to apply `link-ended` to every task of this link and end the link itself. Report events arrive in link order through `applyReports`.
 */
export function step(task: CallerTask, event: CallerEvent, now: number): Change {
	if (task.linkEnd !== undefined) return unchanged(task);
	switch (event.kind) {
		case "input-asked": {
			const { request, asker } = event;
			if (task.inputs.some((input) => input.id === request.input)) return unchanged(task);
			if (hasEnded(task) || task.stop !== undefined)
				throw new Error("A task that is ending cannot take a new input");
			if (request.task !== task.id) throw new Error("Input for a different task");
			readRequest(request);
			return unchanged({
				...task,
				inputs: [...task.inputs, { id: request.input, request, asker, phase: "waiting" }],
			});
		}
		case "sent":
			return event.request.op === "start" && !task.startSent
				? unchanged({ ...task, startSent: true })
				: unchanged(task);
		case "no-answer":
			return unchanged(task);
		case "confirmed":
			return confirmInput(task, event.input);
		case "refused":
			return refuse(task, event);
		case "report":
			return applyReport(task, event.report, now);
		case "stop-asked":
			if (hasEnded(task) || task.stop !== undefined) return unchanged(task);
			return unchanged({ ...task, state: "stopping", stop: { id: event.id, asker: event.asker, phase: "waiting" } });
		case "stop-confirmed":
			return confirmStop(task, event.result);
		case "link-ended": {
			const closed = { ...task, linkEnd: event.reason };
			if (hasEnded(task)) return unchanged(closed);
			return finish(closed, { state: "lost", reason: event.reason }, () => ({ kind: "lost" }));
		}
	}
}

/** Whether an acknowledged stop remains eligible for retry at the intervals of nextDelay (T9). */
export function shouldRepeatStop(task: CallerTask): boolean {
	return task.linkEnd === undefined && task.stop?.phase === "recorded" && !hasEnded(task);
}

/** The next eligible task request on a usable link, before applying the link's retry delay. The caller records a `sent` event before dispatching it (T6). */
export function nextToSend(task: CallerTask): TaskRequest | undefined {
	if (task.linkEnd !== undefined || task.state === "refused") return undefined;
	if (task.stop !== undefined) {
		return task.stop.phase === "waiting" || shouldRepeatStop(task) ? { op: "stop", task: task.id } : undefined;
	}
	if (hasEnded(task)) return undefined;
	return task.inputs.find((input) => input.phase === "waiting")?.request;
}

/** The next report request for this link. Every authenticated page, including an empty page, can be followed immediately while the link is usable (T14). */
export function nextReports(
	tasks: Iterable<CallerTask>,
	after: Reports["after"],
	closing: boolean,
): Reports | undefined {
	if (closing) return undefined;
	for (const task of tasks) {
		const handedOn = task.handedOn;
		if (task.linkEnd !== undefined) continue;
		if (!hasEnded(task) || (handedOn !== undefined && "pending" in handedOn && handedOn.pending > 0)) {
			return after === undefined
				? { op: "reports", wait: WAIT_MAX_MS }
				: { op: "reports", wait: WAIT_MAX_MS, after };
		}
	}
	return undefined;
}

type ReportChange = {
	tasks: ReadonlyMap<string, CallerTask>;
	after: Reports["after"];
	reports: readonly Report[];
	tell: readonly Notice[];
	linkEnd?: LinkEnd;
};

/**
 * Apply an authenticated report answer using the caller's last persisted cursor (T13). Persist the returned tasks, new reports, cursor and notices together.
 * Replayed numbers add nothing. A conflicting cursor, unknown task or input, or report of work on a refused input signals R2. A page with a gap cannot advance the cursor and throws.
 */
export function applyReports(
	tasks: ReadonlyMap<string, CallerTask>,
	after: Reports["after"],
	answer: Answer<"reports">,
	now: number,
): ReportChange {
	let updated: Map<string, CallerTask> | undefined;
	const reports: Report[] = [];
	const tell: Notice[] = [];
	if (!answer.ok) {
		const linkEnd = refusedLink(answer.code);
		return linkEnd === undefined ? { tasks, after, reports, tell } : { tasks, after, reports, tell, linkEnd };
	}
	for (const report of answer.reports) {
		if (after !== undefined && report.number <= after.number) {
			if (report.number === after.number && report.id !== after.id) {
				return { tasks: updated ?? tasks, after, reports, tell, linkEnd: "gone-back" };
			}
			continue;
		}
		if (report.number !== (after?.number ?? 0) + 1) throw new Error("Gap in the link's report page");
		const task = (updated ?? tasks).get(report.task);
		if (task === undefined) return { tasks: updated ?? tasks, after, reports, tell, linkEnd: "gone-back" };
		const change = step(task, { kind: "report", report }, now);
		if (change.linkEnd !== undefined)
			return { tasks: updated ?? tasks, after, reports, tell, linkEnd: change.linkEnd };
		if (change.task !== task) {
			updated ??= new Map(tasks);
			updated.set(task.id, change.task);
		}
		reports.push(report);
		tell.push(...change.tell);
		after = { number: report.number, id: report.id };
	}
	return { tasks: updated ?? tasks, after, reports, tell };
}
