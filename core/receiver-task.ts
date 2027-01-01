import { ANSWER_MAX_BYTES, LINK_MAX_INPUTS } from "./limits.ts";
import { type Answer, cutText, isForNow, type RefusalCode, type Report, type Request, type Terms } from "./wire.ts";

type TaskRequest = Extract<Request, { op: "start" | "input" | "stop" }>;
type TaskAnswer = Answer<TaskRequest["op"]>;
type Refusal = Extract<TaskAnswer, { ok: false }>;
type TransientCode = Extract<Refusal, { forNow: true }>["code"];
type RecordedCode = Extract<Answer<"stop">, { outcome: "refused" }>["reason"];
type Failure = Extract<Report, { kind: "failed" }>["reason"];
type Stopper = Extract<Report, { kind: "stopped" }>["by"];
type ReportBody<Variant = Report> = Variant extends Report ? Omit<Variant, "number" | "id" | "task" | "at"> : never;
type Reply = { answer: string; cut: boolean } | { silent: true };
type Rest = { kind: "answer"; text: string } | { kind: "no-reply" } | { kind: "error"; reason: Failure };
type End = { kind: "stopped"; by: Stopper } | { kind: "failed"; reason: Failure };
type Cleanup = "all" | "handed-on";
type Fingerprint = { readonly digest: string; readonly idHeldElsewhere: boolean };
type HandedOn = { readonly pending: number; readonly left: readonly string[] };
type HandedOnOutcome = "pending" | "lost" | { readonly left: number };

/** A snapshot from the link's transaction. Counts are per link, and the next report number is 1 for an empty link. */
export type ReceiverLink = {
	readonly terms: Terms;
	readonly state: "active" | "waiting" | "revoked" | "gone_back";
	readonly access: "allowed" | "not_allowed" | "unavailable";
	readonly expired?: boolean;
	readonly unfinished: number;
	readonly idCount: number;
	readonly nextReportNumber: number;
};

/** A caller's wire request or the result of a lane step. A digest covers the entire request, and idHeldElsewhere is the per-link lookup for a start or input id outside this task. Rest means all work of that input, including delivery and handling of onward outcomes, has come to rest. */
export type ReceiverEvent =
	| (Extract<TaskRequest, { op: "start" | "input" }> & Fingerprint)
	| Extract<TaskRequest, { op: "stop" }>
	| { op: "making-session" }
	| { op: "session-made"; session: string; conversation: string }
	| { op: "placing"; input: string; answeredAt?: number }
	| { op: "placed"; input: string }
	| { op: "came-to-rest"; input: string; outcome: Rest }
	| { op: "placement-unknown"; input: string }
	| { op: "failed"; reason: Failure }
	| { op: "taken-over"; cause: "written"; unplaced?: string }
	| { op: "taken-over"; cause: "stopped" | "archived" | "removed" }
	| { op: "stop-done"; unplaced?: string }
	| { op: "ended" }
	/** A snapshot across all inputs, keyed by the link and id of each direct task. An outcome with a left count is the direct task's final settlement. */
	| { op: "handed-on"; tasks: Readonly<Record<string, HandedOnOutcome>> };

type Input = { readonly id: string; readonly text: string; readonly digest: string };

/** An accepted input's durable place in the lane, including the answer marker saved before sending it. */
export type ReceiverInput = Input &
	(
		| { phase: "held" }
		| { phase: "placing"; answeredAt?: number }
		| { phase: "placed"; answeredAt?: number }
		| { phase: "answered"; outcome: Reply }
		| { phase: "cut-short" | "dropped" }
	);

type Session = { phase: "none" } | { phase: "making" } | { phase: "made"; id: string; conversation: string };

type Refused = { readonly digest: string; readonly reason: RecordedCode };
type TaskRow = {
	readonly id: string;
	readonly refusedInputs: Readonly<Record<string, Refused>>;
};
type StartedTask = TaskRow & {
	readonly kind: "task";
	readonly state: "accepted" | "working" | "answered" | "failed" | "stopped";
	readonly crossed: number;
	readonly asker: string;
	readonly name?: string;
	readonly startDigest: string;
	readonly session: Session;
	readonly inputs: readonly ReceiverInput[];
	readonly ending?: End;
	readonly stopRecorded: boolean;
	readonly stopHandedOn?: true;
	readonly handedOn: HandedOn;
	readonly awaitingSettlement: boolean;
};
type RefusedStart = TaskRow & { readonly kind: "refused-start"; readonly state: "refused"; readonly start: Refused };
type StoppedBeforeStart = TaskRow & {
	readonly kind: "stopped-before-start";
	readonly state: "stopped";
	readonly startDigest?: string;
};

/** The records for one id in one link, including a refused start or a stop that preceded the start. */
export type ReceiverTask = StartedTask | RefusedStart | StoppedBeforeStart;

/** The lane's next action. A placing input already has a durable intent, so the lane must reconcile it with the session before any send. */
export type ReceiverWork =
	| { kind: "make-session" }
	| { kind: "place"; input: Extract<ReceiverInput, { phase: "held" | "placing" }> }
	| { kind: "wait" }
	| { kind: "stop-session"; scope: Cleanup }
	| { kind: "nothing" };

type Change = { task: ReceiverTask | undefined; reports?: readonly ReportBody[]; answer?: TaskAnswer };

const REFUSAL_TEXT: Record<RefusalCode, string> = {
	busy: "The link is at its task limit.",
	no_room: "There is no room for the work handed on.",
	unavailable: "The receiver cannot check access right now.",
	waiting: "The link is waiting for confirmation.",
	expired: "The link has expired.",
	not_allowed: "The link does not allow that work.",
	ended: "The task has ended.",
	too_many_links: "The task has crossed too many links.",
	invalid: "The request is invalid.",
	full: "The link cannot hold another request.",
	conflict: "The id was recorded with different content.",
	unknown_task: "The link does not hold that task.",
	revoked: "The link was revoked.",
	gone_back: "The link's records went back.",
};

const MAX_LINKS_CROSSED = 3;

function transient(code: RefusalCode): code is TransientCode {
	return isForNow(code);
}

function refuse({ terms }: ReceiverLink, code: RefusalCode): Refusal {
	const text = REFUSAL_TEXT[code];
	if (transient(code)) return { ok: false, code, text, terms, forNow: true };
	return { ok: false, code, text, terms, forNow: false };
}

function recorded({ terms }: ReceiverLink): Extract<Answer<"start">, { ok: true }> {
	return { ok: true, recorded: true, terms };
}

function accessRefusal(link: ReceiverLink, now: number): "expired" | "not_allowed" | "unavailable" | undefined {
	if (link.expired || now >= link.terms.expiresAt) return "expired";
	if (link.access !== "allowed") return link.access;
}

function atTaskLimit(link: ReceiverLink): boolean {
	return link.unfinished >= link.terms.limits.tasksAtOnce;
}

function start(
	link: ReceiverLink,
	task: ReceiverTask | undefined,
	event: Extract<ReceiverEvent, { op: "start" }>,
	now: number,
): Change {
	const { task: id, digest, crossed, asker, name, text } = event;
	if (event.idHeldElsewhere) return { task, answer: refuse(link, "conflict") };
	if (task?.kind === "task")
		return { task, answer: task.startDigest === digest ? recorded(link) : refuse(link, "conflict") };
	if (task?.kind === "refused-start") {
		return { task, answer: refuse(link, task.start.digest === digest ? task.start.reason : "conflict") };
	}
	if (task?.kind === "stopped-before-start") {
		if (task.startDigest === undefined)
			return { task: { ...task, startDigest: digest }, answer: refuse(link, "ended") };
		return { task, answer: refuse(link, task.startDigest === digest ? "ended" : "conflict") };
	}
	if (link.idCount >= LINK_MAX_INPUTS) return { task, answer: refuse(link, "full") };

	const reason =
		crossed > MAX_LINKS_CROSSED
			? "too_many_links"
			: (accessRefusal(link, now) ?? (crossed > 1 && atTaskLimit(link) ? "no_room" : undefined));
	if (reason === "unavailable") return { task, answer: refuse(link, reason) };
	if (reason !== undefined) {
		return {
			task: { kind: "refused-start", state: "refused", id, start: { digest, reason }, refusedInputs: {} },
			answer: refuse(link, reason),
		};
	}
	if (atTaskLimit(link)) return { task, answer: refuse(link, "busy") };
	return {
		task: {
			kind: "task",
			state: "accepted",
			id,
			crossed,
			asker,
			name,
			startDigest: digest,
			session: { phase: "none" },
			inputs: [{ id, text, digest, phase: "held" }],
			refusedInputs: {},
			stopRecorded: false,
			handedOn: { pending: 0, left: [] },
			awaitingSettlement: false,
		},
		answer: recorded(link),
		reports: [{ kind: "accepted" }],
	};
}

function terminal(task: StartedTask): boolean {
	return task.state === "failed" || task.state === "stopped";
}

function refuseInput(link: ReceiverLink, task: ReceiverTask, id: string, digest: string, reason: RecordedCode): Change {
	return {
		task: { ...task, refusedInputs: { ...task.refusedInputs, [id]: { digest, reason } } },
		answer: refuse(link, reason),
	};
}

function input(
	link: ReceiverLink,
	task: ReceiverTask | undefined,
	event: Extract<ReceiverEvent, { op: "input" }>,
	now: number,
): Change {
	const full = link.idCount >= LINK_MAX_INPUTS;
	if (!task) return { task, answer: refuse(link, "unknown_task") };
	const { input: id, digest, text } = event;
	if (event.idHeldElsewhere || id === task.id) return { task, answer: refuse(link, "conflict") };
	const refused = task.refusedInputs[id];
	if (refused) return { task, answer: refuse(link, refused.digest === digest ? refused.reason : "conflict") };
	const accepted = task.kind === "task" ? task.inputs.find((item) => item.id === id) : undefined;
	if (accepted) return { task, answer: accepted.digest === digest ? recorded(link) : refuse(link, "conflict") };
	if (task.kind !== "task" || task.ending !== undefined) {
		if (full) return { task, answer: refuse(link, "ended") };
		return refuseInput(link, task, id, digest, "ended");
	}
	if (full) return { task, answer: refuse(link, "full") };
	const needsSlot = task.state === "answered" && atTaskLimit(link);
	const reason = link.terms.limits.followUps
		? (accessRefusal(link, now) ?? (needsSlot && task.crossed > 1 ? "no_room" : undefined))
		: "not_allowed";
	if (reason === "unavailable") return { task, answer: refuse(link, reason) };
	if (reason !== undefined) return refuseInput(link, task, id, digest, reason);
	if (needsSlot) return { task, answer: refuse(link, "busy") };
	return {
		task: {
			...task,
			state: task.state === "answered" ? "working" : task.state,
			inputs: [...task.inputs, { id, text, digest, phase: "held" }],
		},
		answer: recorded(link),
	};
}

function finish(task: StartedTask, end: End, unplaced?: string): Change {
	const cutShort: string[] = [];
	const dropped: string[] = [];
	const knownUnplaced = end.kind === "failed" && end.reason === "unclear" ? undefined : unplaced;
	const inputs = task.inputs.map((item): ReceiverInput => {
		if (item.phase === "held" || (item.phase === "placing" && item.id === knownUnplaced)) {
			dropped.push(item.id);
			return { ...item, phase: "dropped" };
		}
		if (item.phase === "placing" || item.phase === "placed") {
			cutShort.push(item.id);
			return { ...item, phase: "cut-short" };
		}
		return item;
	});
	const { pending, left } = task.handedOn;
	const reports: ReportBody[] = [{ ...end, cutShort, dropped, handedOn: pending + left.length }];
	if (pending === 0 && left.length > 0) reports.push({ kind: "handed-on-settled", left: left.length });
	return { task: { ...task, state: end.kind, ending: end, inputs, awaitingSettlement: pending > 0 }, reports };
}

function endAfterCleanup(task: StartedTask, ending: End): Change {
	if (task.session.phase !== "made") return finish(task, ending);
	return { task: { ...task, ending } };
}

function askStop(task: StartedTask, by: Stopper): Change {
	if (task.ending !== undefined) return { task };
	return endAfterCleanup(task, { kind: "stopped", by });
}

function stop(link: ReceiverLink, task: ReceiverTask | undefined, id: string): Change {
	if (!task) {
		if (link.idCount >= LINK_MAX_INPUTS) return { task, answer: { ok: true, outcome: "stopped", terms: link.terms } };
		return {
			task: { kind: "stopped-before-start", state: "stopped", id, refusedInputs: {} },
			answer: recorded(link),
			reports: [{ kind: "stopped", by: "caller", cutShort: [], dropped: [], handedOn: 0 }],
		};
	}
	if (task.kind === "refused-start") {
		return { task, answer: { ok: true, outcome: "refused", reason: task.start.reason, terms: link.terms } };
	}
	if (task.kind === "stopped-before-start" || task.stopRecorded) return { task, answer: recorded(link) };
	return { ...askStop({ ...task, stopRecorded: true }, "caller"), answer: recorded(link) };
}

function nextInput(task: StartedTask): ReceiverInput | undefined {
	return task.inputs.find((item) => item.phase === "held" || item.phase === "placing" || item.phase === "placed");
}

/** The lane may only act on committed rows. It waits after sending an input until the session supplies the rest event. */
export function nextWork(task: ReceiverTask | undefined): ReceiverWork {
	if (task?.kind !== "task") return { kind: "nothing" };
	if (task.stopHandedOn) return { kind: "stop-session", scope: "handed-on" };
	if (terminal(task)) return { kind: task.awaitingSettlement ? "wait" : "nothing" };
	if (task.ending) return { kind: "stop-session", scope: "all" };
	if (task.session.phase !== "made") return { kind: "make-session" };
	const input = nextInput(task);
	if (input?.phase === "held" || input?.phase === "placing") return { kind: "place", input };
	return { kind: "wait" };
}

function replaceInput(task: StartedTask, replacement: ReceiverInput): StartedTask {
	return { ...task, inputs: task.inputs.map((item) => (item.id === replacement.id ? replacement : item)) };
}

function cameToRest(
	task: StartedTask,
	item: ReceiverInput | undefined,
	event: Extract<ReceiverEvent, { op: "came-to-rest" }>,
): Change {
	if (
		item?.phase !== "placed" ||
		item.id !== event.input ||
		(task.ending?.kind === "stopped" && task.ending.by === "receiver")
	) {
		return { task };
	}
	const { outcome } = event;
	if (outcome.kind === "error") return endAfterCleanup(task, { kind: "failed", reason: outcome.reason });
	let reply: Reply;
	if (outcome.kind === "answer") {
		const { text, cut } = cutText(outcome.text, ANSWER_MAX_BYTES);
		reply = { answer: text, cut };
	} else {
		reply = { silent: true };
	}
	const updated = replaceInput(task, { ...item, phase: "answered", outcome: reply });
	return {
		task: { ...updated, state: nextInput(updated) ? "working" : "answered" },
		reports: [{ kind: "ended", input: item.id, ...reply }],
	};
}

function handedOn(task: StartedTask, outcomes: Readonly<Record<string, HandedOnOutcome>>): Change {
	if (terminal(task) && !task.awaitingSettlement) return { task };
	let pending = 0;
	// A lost link can be removed, but its unconfirmed task still counts.
	const left = new Set(task.handedOn.left);
	for (const [id, outcome] of Object.entries(outcomes)) {
		if (left.has(id)) continue;
		if (outcome === "pending") pending += 1;
		else if (outcome === "lost" || outcome.left > 0) left.add(id);
	}
	if (task.handedOn.pending === pending && task.handedOn.left.length === left.size) return { task };
	const updated = { ...task, handedOn: { pending, left: [...left] } };
	if (!task.awaitingSettlement || pending > 0) return { task: updated };
	return {
		task: { ...updated, awaitingSettlement: false },
		reports: [{ kind: "handed-on-settled", left: left.size }],
	};
}

function sessionStep(task: StartedTask, event: Exclude<ReceiverEvent, TaskRequest>): Change {
	if (event.op === "handed-on") return handedOn(task, event.tasks);
	if (event.op === "stop-done") {
		if (terminal(task)) return { task: task.stopHandedOn ? { ...task, stopHandedOn: undefined } : task };
		return task.ending ? finish(task, task.ending, event.unplaced) : { task };
	}
	if (terminal(task)) return { task };
	if (event.op === "taken-over" && event.cause === "written") {
		const ending = task.ending ?? { kind: "stopped", by: "receiver" };
		return finish({ ...task, stopHandedOn: true }, ending, event.unplaced);
	}
	if (task.ending?.kind === "failed") return { task };
	const item = nextInput(task);
	switch (event.op) {
		case "making-session":
			if (task.session.phase !== "none") return { task };
			return { task: { ...task, session: { phase: "making" } } };
		case "session-made":
			if (task.session.phase !== "making") return { task };
			return { task: { ...task, session: { phase: "made", id: event.session, conversation: event.conversation } } };
		case "placing":
			if (
				task.ending !== undefined ||
				task.session.phase !== "made" ||
				item?.phase !== "held" ||
				item.id !== event.input
			) {
				return { task };
			}
			return { task: replaceInput(task, { ...item, phase: "placing", answeredAt: event.answeredAt }) };
		case "placed":
			if (item?.phase !== "placing" || item.id !== event.input) return { task };
			return { task: replaceInput({ ...task, state: "working" }, { ...item, phase: "placed" }) };
		case "came-to-rest":
			return cameToRest(task, item, event);
		case "placement-unknown":
			if (item?.phase !== "placing" || item.id !== event.input) return { task };
			return endAfterCleanup(task, { kind: "failed", reason: "unclear" });
		case "failed":
			return endAfterCleanup(task, { kind: "failed", reason: event.reason });
		case "taken-over":
			return askStop(task, "receiver");
		case "ended":
			return askStop(task, "receiver");
	}
}

function transition(link: ReceiverLink, task: ReceiverTask | undefined, event: ReceiverEvent, now: number): Change {
	switch (event.op) {
		case "start":
		case "input":
		case "stop":
			if (link.state !== "active") return { task, answer: refuse(link, link.state) };
			if (event.op === "start") return start(link, task, event, now);
			if (event.op === "input") return input(link, task, event, now);
			return stop(link, task, event.task);
		default:
			return task?.kind === "task" ? sessionStep(task, event) : { task };
	}
}

/** Reduce one event against the rows of its link and task. Commit the returned rows and reports together before answering or acting. Report ids are supplied in order, with up to two needed when an end and a settlement coincide. A local end event that can prove an in-flight input was never placed supplies its id as unplaced. */
export function step(
	link: ReceiverLink,
	task: ReceiverTask | undefined,
	event: ReceiverEvent & { readonly reportIds: readonly string[] },
	now: number,
): { task: ReceiverTask | undefined; reports: Report[]; answer: TaskAnswer | undefined; next: ReceiverWork } {
	const change = transition(link, task, event, now);
	const reports: Report[] = [];
	for (const body of change.reports ?? []) {
		const id = event.reportIds[reports.length];
		if (!change.task || id === undefined) throw new Error("A report needs its task and a supplied id.");
		reports.push({ ...body, task: change.task.id, at: now, number: link.nextReportNumber + reports.length, id });
	}
	return { task: change.task, reports, answer: change.answer, next: nextWork(change.task) };
}
