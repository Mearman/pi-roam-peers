import { nextDelay } from "../src/core/backoff.ts";
import {
	applyReports,
	type CallerEvent,
	type CallerTask,
	step as callerStep,
	type LinkEnd,
	type Notice,
	nextReports,
	nextToSend,
	shouldRepeatStop,
	startTask,
} from "../src/core/caller-task.ts";
import { DEFAULT_LIMITS, LINK_MAX_INPUTS } from "../src/core/limits.ts";
import {
	nextWork,
	type ReceiverEvent,
	type ReceiverLink,
	type ReceiverTask,
	step as receiverStep,
} from "../src/core/receiver-task.ts";
import {
	type Answer,
	type Report,
	type Request,
	readAnswer,
	readRequest,
	type Terms,
	VERSION,
} from "../src/core/wire.ts";

type Reports = Extract<Request, { op: "reports" }>;
type TaskRequest = Extract<Request, { op: "start" | "input" | "stop" }>;
type Input = Exclude<TaskRequest, { op: "stop" }>;
type Work = Extract<ReceiverEvent, { op: "came-to-rest" }>["outcome"];
type CloseReason = "closed" | "gone-back";
type Delivery = { notice: Notice; phase: "ready" | "delivering" | "done" | "unclear" };
type Caller = {
	readonly tasks: ReadonlyMap<string, CallerTask>;
	readonly reports: readonly Report[];
	readonly after?: Reports["after"];
	readonly notices: ReadonlyMap<string, Delivery>;
	readonly closing?: CloseReason;
	readonly ended?: LinkEnd;
};
type Receiver = {
	readonly tasks: ReadonlyMap<string, ReceiverTask>;
	readonly reports: readonly Report[];
	readonly state: ReceiverLink["state"];
	readonly terms: Terms;
};
type Session = {
	readonly placed: Set<string>;
	unclear: boolean;
	running?: string;
	ready?: Work;
};
type Envelope = { request: Request; stream: string; attempt: number; epoch: number };
type Packet = Envelope &
	({ direction: "request"; json: string } | { direction: "answer"; json: string; verified: boolean });
type Retry = { at: number; failures: number; attempt: number };
type History<T> = Map<string, Map<number, Set<T>>>;
type RemoteEnd = Extract<CallerTask["state"], "failed" | "stopped" | "refused">;
type RemoteOutcome = "accepted" | "answered" | "refused" | "cut-short" | "dropped";

export type Mutation =
	| "place-before-recording"
	| "forget-unknown-stop"
	| "resend-confirmed"
	| "trust-stranger"
	| "record-busy"
	| "report-number-only"
	| "deliver-without-id"
	| "forget-refusal"
	| "settle-on-stop-ask"
	| "skip-recorded-stop"
	| "settle-overtaken-start"
	| "ignore-report-for-refused-input";

export type ActionName =
	| "start"
	| "follow"
	| "stop"
	| "send"
	| "poll"
	| "deliver"
	| "lose"
	| "repeat"
	| "stranger"
	| "wait"
	| "lane"
	| "answer"
	| "silent"
	| "fail"
	| "write"
	| "notice"
	| "crash-caller"
	| "crash-receiver"
	| "crash-session"
	| "crash-asker"
	| "expire"
	| "extend"
	| "tighten"
	| "loosen"
	| "revoke"
	| "close"
	| "save-caller"
	| "save-receiver"
	| "restore-caller"
	| "restore-receiver";
export type Action = readonly [ActionName, number?, number?];

export type Counts = {
	steps: number;
	commits: number;
	crashes: number;
	requestLosses: number;
	answerLosses: number;
	repeats: number;
	reorders: number;
	restores: number;
	restoredPlacements: number;
	r2Closures: number;
};

const ASKERS = 3;
const TICK = 1_000;
const TIMEOUT = 8 * TICK;
const PAGE = 3;
const EMPTY_CALLER: Caller = { tasks: new Map(), reports: [], notices: new Map() };
const EMPTY_RECEIVER: Receiver = {
	tasks: new Map(),
	reports: [],
	state: "active",
	terms: { revision: 0, versions: [VERSION], limits: { ...DEFAULT_LIMITS, tasksAtOnce: 2 }, expiresAt: 1_000_000_000 },
};

function id(serial: number, series = 0): string {
	return `00000000-0000-0000-${series.toString(16).padStart(4, "0")}-${serial.toString(16).padStart(12, "0")}`;
}

function put<K, V>(map: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> {
	return new Map(map).set(key, value);
}

function inputId(request: Input): string {
	return request.op === "start" ? request.task : request.input;
}

function ended(task: CallerTask): boolean {
	return task.state === "failed" || task.state === "stopped" || task.state === "refused" || task.state === "lost";
}

function remember<T>(history: History<T>, id: string, epoch: number, value: T): void {
	let epochs = history.get(id);
	if (epochs === undefined) {
		epochs = new Map();
		history.set(id, epochs);
	}
	let values = epochs.get(epoch);
	if (values === undefined) {
		values = new Set();
		epochs.set(epoch, values);
	}
	values.add(value);
}

function confirmedBefore<T>(history: History<T>, id: string, value: T, epoch: number): boolean {
	const epochs = history.get(id);
	if (epochs === undefined) return false;
	for (const [recorded, values] of epochs) if (recorded < epoch && values.has(value)) return true;
	return false;
}

export class Violation extends Error {
	readonly rule: string;

	constructor(rule: string, message: string) {
		super(`${rule}: ${message}`);
		this.rule = rule;
	}
}

function check(condition: unknown, rule: string, message: string): asserts condition {
	if (!condition) throw new Violation(rule, message);
}

/** Immutable store snapshots model transactions. Sessions and packets live outside the plugin's stores. */
class World {
	readonly counts: Counts = {
		steps: 0,
		commits: 0,
		crashes: 0,
		requestLosses: 0,
		answerLosses: 0,
		repeats: 0,
		reorders: 0,
		restores: 0,
		restoredPlacements: 0,
		r2Closures: 0,
	};
	private caller = EMPTY_CALLER;
	private receiver = EMPTY_RECEIVER;
	private callerBackup = EMPTY_CALLER;
	private receiverBackup = { store: EMPTY_RECEIVER, sessions: new Map<string, Session>() };
	private sessions = new Map<string, Session>();
	private readonly making = new Map<string, string>();
	private readonly packets: Packet[] = [];
	private readonly retries = new Map<string, Retry>();
	private readonly receipts = new Map<string, Set<string>>();
	private readonly uncertainAskers = new Set<string>();
	private readonly accepted = new Set<string>();
	private readonly refused = new Set<string>();
	private readonly stopped = new Set<string>();
	private readonly confirmed = new Set<string>();
	private readonly outcomes: History<RemoteOutcome> = new Map();
	private readonly remoteEnds: History<RemoteEnd> = new Map();
	private readonly reportEpochs = new Map<string, number>();
	private readonly shown = new Set<string>();
	private readonly placed = new Map<string, number>();
	private readonly stickyBusy = new Map<string, Answer<"start">>();
	private readonly reportIds = new Set<string>();
	private epoch = 0;
	private receiverEpoch = 0;
	private serial = 0;
	private time = 0;
	private lastAnswer = 0;
	private readonly mutation: Mutation | undefined;
	private readonly reserved: number;

	constructor(mutation?: Mutation, reserved = 0) {
		this.mutation = mutation;
		this.reserved = reserved;
	}

	private get receiverTime(): number {
		return this.time + 5 * TICK;
	}

	private get callerTime(): number {
		return this.time + 20 * TICK;
	}

	private commitCaller(caller: Caller): void {
		this.caller = caller;
		this.counts.commits++;
	}

	private commitReceiver(receiver: Receiver): void {
		this.receiver = receiver;
		this.counts.commits++;
	}

	private withNotices(store: Caller, notices: readonly Notice[]): Caller {
		if (notices.length === 0) return store;
		const pending = new Map(store.notices);
		for (const notice of notices) {
			check(!pending.has(notice.id), "T15", `queued notice twice: ${notice.id}`);
			pending.set(notice.id, { notice, phase: "ready" });
		}
		return { ...store, notices: pending };
	}

	private endCaller(reason: LinkEnd): void {
		if (this.caller.ended !== undefined) return;
		const tasks = new Map<string, CallerTask>();
		const notices: Notice[] = [];
		for (const task of this.caller.tasks.values()) {
			const change = callerStep(task, { kind: "link-ended", reason }, this.callerTime);
			tasks.set(task.id, change.task);
			notices.push(...change.tell);
		}
		this.commitCaller(this.withNotices({ ...this.caller, tasks, ended: reason }, notices));
	}

	private close(reason: CloseReason): void {
		if (this.caller.ended !== undefined || this.caller.closing !== undefined) return;
		this.commitCaller({ ...this.caller, closing: reason });
	}

	private changeCaller(task: CallerTask, event: CallerEvent): void {
		const change = callerStep(task, event, this.callerTime);
		if (change.linkEnd === "gone-back") this.close("gone-back");
		else if (change.linkEnd !== undefined) this.endCaller(change.linkEnd);
		if (change.task === task) return;
		let replacement = change.task;
		if (event.kind === "stop-asked" && this.mutation === "settle-on-stop-ask") {
			const premature = callerStep(
				replacement,
				{ kind: "stop-confirmed", result: { outcome: "stopped" } },
				this.callerTime,
			);
			replacement = { ...replacement, inputs: premature.task.inputs };
		}
		if (event.kind === "stop-asked")
			check(replacement.inputs === task.inputs, "T22", "asking for a stop settled inputs");
		this.commitCaller(
			this.withNotices({ ...this.caller, tasks: put(this.caller.tasks, task.id, replacement) }, change.tell),
		);
	}

	private changeReceiver(taskId: string, event: ReceiverEvent, task: ReceiverTask | undefined, idCount = 0) {
		const { terms, state, reports, tasks } = this.receiver;
		let unfinished = 0;
		for (const row of tasks.values()) {
			if (row.state === "accepted" || row.state === "working") unfinished++;
		}
		const change = receiverStep(
			{ terms, state, unfinished, idCount, access: "allowed", nextReportNumber: reports.length + 1 },
			task,
			{ ...event, reportIds: [id(++this.serial, 1), id(++this.serial, 1)] },
			this.receiverTime,
		);
		const forgotten = this.mutation === "forget-unknown-stop" && event.op === "stop" && task === undefined;
		if (!forgotten && (change.task !== task || change.reports.length > 0) && change.task !== undefined) {
			this.commitReceiver({
				...this.receiver,
				tasks: put(tasks, taskId, change.task),
				reports: [...reports, ...change.reports],
			});
		}
		return change;
	}

	private alterTerms(limits: Terms["limits"], expiresAt: number): void {
		const { terms } = this.receiver;
		this.commitReceiver({ ...this.receiver, terms: { ...terms, limits, expiresAt, revision: terms.revision + 1 } });
	}

	private revoke(state: "revoked" | "gone_back"): void {
		if (this.receiver.state !== "active") return;
		this.commitReceiver({ ...this.receiver, state });
	}

	private ask(kind: "start" | "follow" | "stop", taskId: string, slot: number, detail: number): void {
		if (this.caller.closing !== undefined || this.caller.ended !== undefined) return;
		const task = this.caller.tasks.get(taskId);
		const asker = `asker ${slot % ASKERS}`;
		if (kind === "start" && task === undefined) {
			const start = startTask({ op: "start", task: taskId, asker, crossed: 1, text: `Start ${slot}` }, asker);
			this.commitCaller({ ...this.caller, tasks: put(this.caller.tasks, taskId, start) });
		} else if (kind === "follow" && task !== undefined && !ended(task) && task.stop === undefined) {
			const input = id(slot * 32 + detail, 2);
			this.changeCaller(task, {
				kind: "input-asked",
				asker,
				request: { op: "input", task: taskId, input, text: `Input ${detail}` },
			});
		} else if (kind === "stop" && task !== undefined) {
			this.changeCaller(task, { kind: "stop-asked", asker, id: id(slot, 3) });
		}
	}

	private nextTaskRequest(task: CallerTask): TaskRequest | undefined {
		if (this.mutation === "skip-recorded-stop" && task.stop?.phase === "recorded") return undefined;
		return nextToSend(task);
	}

	private send(taskId?: string): void {
		if (this.caller.ended !== undefined) return;
		if (this.caller.closing !== undefined) {
			if (taskId === undefined) {
				const request: Request =
					this.caller.closing === "gone-back" ? { op: "close", reason: "gone_back" } : { op: "close" };
				this.dispatch(request, "close");
			}
			return;
		}
		if (taskId === undefined) {
			const request = nextReports(this.caller.tasks.values(), this.caller.after, false);
			if (request !== undefined) this.dispatch(request, "reports");
			return;
		}
		const task = this.caller.tasks.get(taskId);
		if (task === undefined) return;
		const request =
			this.mutation === "resend-confirmed" && this.confirmed.has(taskId) && task.stop === undefined
				? task.inputs[0].request
				: this.nextTaskRequest(task);
		if (request === undefined) return;
		const stream = request.op === "stop" ? `stop/${taskId}` : inputId(request);
		if ((this.retries.get(stream)?.at ?? 0) > this.time) return;
		if (request.op !== "stop") {
			const key = inputId(request);
			check(!this.confirmed.has(key), "T11", `sent confirmed input ${key}`);
			check(task.stop === undefined, "T9", "sent an input while stopping");
			check(
				task.inputs.some((input) => input.id === key),
				"T6",
				"sent an unrecorded input",
			);
		}
		this.changeCaller(task, { kind: "sent", request });
		this.dispatch(request, stream);
	}

	private dispatch(request: Request, stream: string): void {
		const retry = this.retries.get(stream);
		if (retry !== undefined && retry.at > this.time) return;
		const attempt = ++this.serial;
		const failures = retry === undefined ? 0 : retry.failures + 1;
		const delay = nextDelay(failures, this.time - this.lastAnswer, 0);
		this.retries.set(stream, { attempt, at: this.time + TIMEOUT + delay, failures });
		this.packets.push({
			direction: "request",
			request,
			json: JSON.stringify(request),
			stream,
			attempt,
			epoch: this.epoch,
		});
	}

	private retry(packet: Envelope, again: boolean): void {
		const slot = this.retries.get(packet.stream);
		if (slot?.attempt !== packet.attempt) return;
		if (!again) this.retries.delete(packet.stream);
		else {
			const wait = nextDelay(slot.failures, this.time - this.lastAnswer, 0);
			this.retries.set(packet.stream, { ...slot, at: this.time + wait });
		}
	}

	private control(request: Exclude<Request, TaskRequest>): Answer {
		const { terms, state, reports } = this.receiver;
		if (state === "revoked" || state === "gone_back")
			return { ok: false, forNow: false, code: state, text: "Link ended", terms };
		if (request.op === "close") {
			this.revoke(request.reason ?? "revoked");
			return { ok: true, closed: true, terms };
		}
		if (request.op === "confirm") throw new Error("The simulated link is already formed");
		const { after } = request;
		const number = after?.number ?? 0;
		if (after !== undefined && reports[number - 1]?.id !== after.id) {
			if (this.mutation !== "report-number-only" || reports[number - 1] === undefined) {
				this.revoke("gone_back");
				return { ok: false, forNow: false, code: "gone_back", text: "Report cursor not held", terms };
			}
		}
		check(
			after === undefined || reports[number - 1]?.id === after.id,
			"R2",
			"accepted a report cursor with the wrong id",
		);
		return { ok: true, reports: reports.slice(number, number + PAGE), terms };
	}

	private receive(packet: Packet): void {
		const request = readRequest(JSON.parse(packet.json));
		let answer: Answer | undefined;
		if (request.op === "start" || request.op === "input" || request.op === "stop") {
			let row = this.receiver.tasks.get(request.task);
			let count = this.reserved;
			for (const task of this.receiver.tasks.values()) {
				count += Object.keys(task.refusedInputs).length + (task.kind === "task" ? task.inputs.length : 1);
			}
			if (request.op === "stop") {
				const before = this.receiver;
				answer = this.changeReceiver(request.task, request, row, count).answer;
				if (answer?.ok && "recorded" in answer) {
					if (this.stopped.has(request.task))
						check(before === this.receiver, "Q3", "a repeated stop changed the receiver's store");
					this.stopped.add(request.task);
				}
			} else {
				const key = inputId(request);
				if (request.op === "start" && this.mutation === "forget-refusal" && row?.kind === "refused-start")
					row = undefined;
				const before = this.receiver;
				const change = this.changeReceiver(
					request.task,
					{ ...request, digest: packet.json, idHeldElsewhere: false },
					row,
					count,
				);
				answer = this.stickyBusy.get(key) ?? change.answer;
				if (answer?.ok) {
					check(!this.refused.has(key), "T7", `accepted previously refused input ${key}`);
					if (this.accepted.has(key))
						check(before === this.receiver, "Q3", `repeat changed recorded input ${key}`);
					this.accepted.add(key);
				} else if (
					answer &&
					!answer.forNow &&
					["expired", "not_allowed", "ended", "too_many_links", "invalid"].includes(answer.code)
				) {
					this.refused.add(key);
				} else if (answer && !answer.ok && answer.code === "busy") {
					if (this.mutation === "record-busy") this.stickyBusy.set(key, answer);
					check(before === this.receiver && !this.stickyBusy.has(key), "T3", "stored a refusal for now");
				}
			}
		} else answer = this.control(request);
		check(answer !== undefined, "wire", `no answer for ${request.op}`);
		this.rememberAnswer(request, answer);
		this.packets.push({ ...packet, direction: "answer", json: JSON.stringify(answer), verified: true });
	}

	private rememberAnswer(request: Request, answer: Answer): void {
		const epoch = this.receiverEpoch;
		if (!answer.ok) {
			if (answer.forNow || answer.code === "revoked" || answer.code === "gone_back") return;
			if (request.op === "input") remember(this.outcomes, request.input, epoch, "refused");
			if (request.op === "start" && answer.code !== "ended") {
				remember(this.remoteEnds, request.task, epoch, "refused");
				remember(this.outcomes, request.task, epoch, "refused");
			}
		} else if ("reports" in answer) {
			for (const report of answer.reports) {
				if (!this.reportEpochs.has(report.id)) this.reportEpochs.set(report.id, epoch);
				if (report.kind === "accepted") remember(this.outcomes, report.task, epoch, "accepted");
				else if (report.kind === "ended") remember(this.outcomes, report.input, epoch, "answered");
				else if (report.kind === "failed" || report.kind === "stopped") {
					remember(this.remoteEnds, report.task, epoch, report.kind);
					for (const key of report.cutShort) remember(this.outcomes, key, epoch, "cut-short");
					for (const key of report.dropped) remember(this.outcomes, key, epoch, "dropped");
				}
			}
		} else if (request.op === "stop" && "outcome" in answer) {
			remember(this.remoteEnds, request.task, epoch, answer.outcome);
			if (answer.outcome === "refused") remember(this.outcomes, request.task, epoch, "refused");
		} else if (request.op === "start" || request.op === "input") {
			remember(this.outcomes, inputId(request), epoch, "accepted");
		}
	}

	private hear(packet: Extract<Packet, { direction: "answer" }>): void {
		if (packet.epoch !== this.epoch || this.caller.ended !== undefined) return;
		const { request } = packet;
		if (!packet.verified && this.mutation !== "trust-stranger") {
			this.retry(packet, true);
			return;
		}
		const before = this.caller;
		this.lastAnswer = this.time;
		const value: unknown = JSON.parse(packet.json);
		const answer = readAnswer(request.op, value);
		let again = !answer.ok && answer.forNow;
		if (request.op === "close") {
			const reason = this.caller.closing;
			check(reason !== undefined, "Q6", "received a close without having asked for one");
			if (answer.ok || answer.code === "revoked" || answer.code === "gone_back") this.endCaller(reason);
		} else if (this.caller.closing === undefined) {
			if (request.op === "reports") this.hearReports(readAnswer("reports", value));
			else if (request.op !== "confirm") {
				const task = this.caller.tasks.get(request.task);
				check(task !== undefined, "T6", "answer delivered to a request with no local record");
				if (!answer.ok) {
					if (request.op === "start" && answer.code === "ended" && task.stop !== undefined) {
						const code = this.mutation === "settle-overtaken-start" ? "expired" : answer.code;
						this.changeCaller(task, { kind: "refused", request, ...answer, code });
						check(this.caller === before, "T18", "settled a start overtaken by its stop before its report");
					} else {
						this.changeCaller(task, { kind: "refused", request, ...answer });
					}
				} else if (request.op === "stop") {
					const result = readAnswer("stop", value);
					check(result.ok, "wire", "stop answer changed while decoding");
					this.changeCaller(task, { kind: "stop-confirmed", result });
					const updated = this.caller.tasks.get(task.id);
					check(updated !== undefined, "T6", "stop answer removed a recorded task");
					again = this.caller.closing === undefined && shouldRepeatStop(updated);
				} else {
					const key = inputId(request);
					this.confirmed.add(key);
					this.changeCaller(task, { kind: "confirmed", input: key });
				}
			}
		}
		this.retry(packet, again);
		check(packet.verified || before === this.caller, "Q6", "an unauthenticated answer changed the caller's store");
	}

	private reportsWorkOnRefusedInput(store: Caller, report: Report): boolean {
		const task = store.tasks.get(report.task);
		if (task === undefined || report.number <= (store.after?.number ?? 0)) return false;
		const refused = new Set<string>();
		for (const input of task.inputs) {
			if (input.phase === "ended" && input.outcome.kind === "refused") refused.add(input.id);
		}
		switch (report.kind) {
			case "accepted":
				return refused.has(report.task);
			case "ended":
				return refused.has(report.input);
			case "failed":
			case "stopped":
				return report.cutShort.some((id) => refused.has(id)) || report.dropped.some((id) => refused.has(id));
			case "handed-on-settled":
				return false;
		}
	}

	private hearReports(answer: Answer<"reports">): void {
		const store = this.caller;
		const change = applyReports(store.tasks, store.after, answer, this.callerTime);
		const contradiction = answer.ok && answer.reports.some((report) => this.reportsWorkOnRefusedInput(store, report));
		const linkEnd = contradiction && this.mutation === "ignore-report-for-refused-input" ? undefined : change.linkEnd;
		check(!contradiction || linkEnd === "gone-back", "R2", "kept the link after a report of work on a refused input");
		if (change.after !== store.after) {
			for (const report of change.reports) {
				check(
					report.number === this.reportIds.size + 1 && !this.reportIds.has(report.id),
					"T13",
					"report skipped or reapplied",
				);
				this.reportIds.add(report.id);
				if (report.kind === "accepted") this.confirmed.add(report.task);
				else if (report.kind === "ended") this.confirmed.add(report.input);
			}
			this.commitCaller(
				this.withNotices(
					{ ...store, tasks: change.tasks, after: change.after, reports: [...store.reports, ...change.reports] },
					change.tell,
				),
			);
		}
		if (linkEnd === "gone-back" && answer.ok) this.close("gone-back");
		else if (linkEnd !== undefined) this.endCaller(linkEnd);
	}

	private packet(action: "deliver" | "lose" | "repeat" | "stranger", position: number): void {
		const index = position % this.packets.length;
		const packet = this.packets[index];
		if (packet === undefined) return;
		if (action === "repeat") {
			this.packets.push(packet);
			this.counts.repeats++;
			return;
		}
		this.packets.splice(index, 1);
		if (action === "lose") {
			if (packet.direction === "request") this.counts.requestLosses++;
			else this.counts.answerLosses++;
			return;
		}
		if (index > 0) this.counts.reorders++;
		if (action === "stranger") {
			const answer: Answer = {
				ok: false,
				forNow: false,
				code: "revoked",
				text: "Link ended",
				terms: this.receiver.terms,
			};
			this.hear({ ...packet, direction: "answer", verified: false, json: JSON.stringify(answer) });
		} else if (packet.direction === "request") this.receive(packet);
		else this.hear(packet);
	}

	private place(task: ReceiverTask, session: Session, input: string): void {
		check(
			task.kind === "task" && task.inputs.some((row) => row.id === input && row.phase === "placing"),
			"T7",
			"placed before committing placement intent",
		);
		check(!this.stopped.has(task.id), "T18", `placed input after a stop of ${task.id} was recorded`);
		const earlier = this.placed.get(input);
		if (earlier !== undefined) {
			// Section 11 permits a restored receiver to place again until it learns it went back.
			check(earlier < this.receiverEpoch && this.receiver.state === "active", "T8", `placed input twice: ${input}`);
			this.counts.restoredPlacements++;
		}
		check(session.running === undefined, "T4", "placed an input while another input was at work");
		this.placed.set(input, this.receiverEpoch);
		session.placed.add(input);
		session.running = input;
	}

	private lane(taskId: string): void {
		const task = this.receiver.tasks.get(taskId);
		if (task?.kind !== "task") return;
		const apply = (event: ReceiverEvent) => this.changeReceiver(taskId, event, task);
		const session = task.session.phase === "made" ? this.sessions.get(task.session.id) : undefined;
		if (this.receiver.state !== "active" && task.ending === undefined) {
			apply({ op: "ended" });
			return;
		}
		const work = nextWork(task);
		switch (work.kind) {
			case "make-session": {
				if (task.session.phase === "none") apply({ op: "making-session" });
				else {
					const pending = this.making.get(taskId);
					if (pending === undefined) {
						const sessionId = id(++this.serial, 4);
						this.making.set(taskId, sessionId);
						this.sessions.set(sessionId, { placed: new Set(), unclear: false });
					} else {
						apply({ op: "session-made", session: pending, conversation: pending });
						this.making.delete(taskId);
					}
				}
				break;
			}
			case "place": {
				check(session !== undefined, "T1", "placement has no recorded session");
				const { input } = work;
				if (input.phase === "held") {
					if (this.mutation === "place-before-recording") this.place(task, session, input.id);
					apply({ op: "placing", input: input.id, answeredAt: undefined });
				} else if (session.unclear) apply({ op: "placement-unknown", input: input.id });
				else if (session.placed.has(input.id)) apply({ op: "placed", input: input.id });
				else this.place(task, session, input.id);
				break;
			}
			case "stop-session": {
				if (work.scope === "all" && session !== undefined) {
					session.running = undefined;
					session.ready = undefined;
				}
				apply({ op: "stop-done", unplaced: this.unplaced(task, session) });
				break;
			}
			case "wait":
				if (session?.running !== undefined && session.ready !== undefined) {
					apply({ op: "came-to-rest", input: session.running, outcome: session.ready });
					session.running = undefined;
					session.ready = undefined;
				}
				break;
			case "nothing":
				break;
		}
	}

	private unplaced(task: ReceiverTask, session: Session | undefined): string | undefined {
		if (task.kind !== "task" || session === undefined || session.unclear) return undefined;
		return task.inputs.find((input) => input.phase === "placing" && !session.placed.has(input.id))?.id;
	}

	private sessionAction(action: "answer" | "silent" | "fail" | "write" | "crash-session", taskId: string): void {
		const task = this.receiver.tasks.get(taskId);
		if (task?.kind !== "task" || task.session.phase !== "made") return;
		const session = this.sessions.get(task.session.id);
		check(session !== undefined, "T1", "recorded session is missing");
		if (action === "write") {
			this.changeReceiver(
				taskId,
				{ op: "taken-over", cause: "written", unplaced: this.unplaced(task, session) },
				task,
			);
			session.running = undefined;
			session.ready = undefined;
		} else if (action === "crash-session") {
			this.counts.crashes++;
			session.unclear = task.inputs.some((input) => input.phase === "placing");
			if (session.running !== undefined && !session.unclear) session.ready = { kind: "error", reason: "error" };
		} else if (session.running !== undefined && session.ready === undefined) {
			if (action === "answer") session.ready = { kind: "answer", text: `Answer to ${session.running}` };
			else if (action === "silent") session.ready = { kind: "no-reply" };
			else session.ready = { kind: "error", reason: "error" };
		}
	}

	private notice(position: number, loseAcknowledgement = false): void {
		const queue = [...this.caller.notices.values()].filter(
			(entry) => entry.phase === "ready" || entry.phase === "delivering",
		);
		const entry = queue[position % queue.length];
		if (entry === undefined) return;
		const { notice, phase } = entry;
		const save = (next: Delivery["phase"]) =>
			this.commitCaller({ ...this.caller, notices: put(this.caller.notices, notice.id, { notice, phase: next }) });
		if (phase === "ready") save("delivering");
		else if (this.uncertainAskers.has(notice.asker)) save("unclear");
		else {
			const receipts = this.receipts.get(notice.asker) ?? new Set();
			this.receipts.set(notice.asker, receipts);
			const requestId = this.mutation === "deliver-without-id" ? undefined : notice.id;
			if (requestId !== undefined && receipts.has(requestId)) save("done");
			else {
				const effect = `${notice.asker}/${notice.id}`;
				check(!this.shown.has(effect), "T15", `delivered notice twice: ${effect}`);
				this.shown.add(effect);
				if (requestId !== undefined) receipts.add(requestId);
				else if (!loseAcknowledgement) save("done");
			}
		}
	}

	private crashCaller(): void {
		this.epoch++;
		this.retries.clear();
		this.lastAnswer = this.time;
	}

	private crashReceiver(): void {
		for (const session of this.making.values()) this.sessions.delete(session);
		this.making.clear();
	}

	private restoreCaller(): void {
		this.crashCaller();
		this.caller = this.callerBackup;
		this.confirmed.clear();
		this.reportIds.clear();
		for (const report of this.caller.reports) this.reportIds.add(report.id);
		for (const task of this.caller.tasks.values()) {
			for (const input of task.inputs) {
				if (input.phase === "accepted" || (input.phase === "ended" && input.outcome.kind === "answered"))
					this.confirmed.add(input.id);
			}
		}
	}

	private restoreReceiver(): void {
		this.crashReceiver();
		this.receiver = this.receiverBackup.store;
		this.sessions = structuredClone(this.receiverBackup.sessions);
		this.receiverEpoch++;
		this.accepted.clear();
		this.refused.clear();
		this.stopped.clear();
		for (const task of this.receiver.tasks.values()) {
			if (task.kind === "task") {
				for (const input of task.inputs) this.accepted.add(input.id);
				if (task.stopRecorded) this.stopped.add(task.id);
			} else if (task.kind === "refused-start") this.refused.add(task.id);
			else this.stopped.add(task.id);
			for (const key of Object.keys(task.refusedInputs)) this.refused.add(key);
		}
	}

	/** Advance one scheduled action and inspect what the caller can show from answers received so far. */
	act([action, slot = 0, detail = 0]: Action): void {
		this.time += TICK;
		this.counts.steps++;
		const task = id(slot);
		const { limits, expiresAt } = this.receiver.terms;
		switch (action) {
			case "start":
			case "follow":
			case "stop":
				this.ask(action, task, slot, detail);
				break;
			case "send":
				this.send(task);
				break;
			case "poll":
				this.send();
				break;
			case "deliver":
			case "lose":
			case "repeat":
			case "stranger":
				this.packet(action, slot);
				break;
			case "wait":
				this.time += detail * TICK;
				break;
			case "lane":
				this.lane(task);
				break;
			case "answer":
			case "silent":
			case "fail":
			case "write":
			case "crash-session":
				this.sessionAction(action, task);
				break;
			case "notice":
				this.notice(slot, detail === 1);
				break;
			case "crash-caller":
				this.crashCaller();
				this.counts.crashes++;
				break;
			case "crash-receiver":
				this.crashReceiver();
				this.counts.crashes++;
				break;
			case "crash-asker":
				this.uncertainAskers.add(`asker ${slot % ASKERS}`);
				this.counts.crashes++;
				break;
			case "expire":
				this.alterTerms(limits, this.receiverTime);
				break;
			case "extend":
				this.alterTerms(limits, 1_000_000_000);
				break;
			case "tighten":
				this.alterTerms({ ...limits, tasksAtOnce: 1, followUps: false }, expiresAt);
				break;
			case "loosen":
				this.alterTerms({ ...limits, tasksAtOnce: 3, followUps: true }, expiresAt);
				break;
			case "revoke":
				this.revoke("revoked");
				break;
			case "close":
				this.close("closed");
				break;
			case "save-caller":
				this.callerBackup = this.caller;
				break;
			case "save-receiver":
				this.receiverBackup = { store: this.receiver, sessions: structuredClone(this.sessions) };
				break;
			case "restore-caller":
				this.restoreCaller();
				this.counts.restores++;
				break;
			case "restore-receiver":
				this.restoreReceiver();
				this.counts.restores++;
				break;
		}
		this.checkCaller();
	}

	private checkCaller(): void {
		for (const task of this.caller.tasks.values()) {
			if (task.state === "failed" || task.state === "stopped" || task.state === "refused") {
				check(
					confirmedBefore(this.remoteEnds, task.id, task.state, this.receiverEpoch + 1),
					"T20",
					`showed an unconfirmed ${task.state} of ${task.id}`,
				);
			}
			for (const input of task.inputs) {
				if (input.phase !== "ended") continue;
				const first = this.caller.reports.find(
					(report) =>
						report.task === task.id &&
						(report.kind === "failed" ||
							report.kind === "stopped" ||
							(report.kind === "ended" && report.input === input.id)),
				);
				if (first?.kind === "ended")
					check(input.outcome.kind === "answered", "T22", `lost the earlier answer of ${input.id}`);
				if (input.outcome.kind === "answered") {
					check(first?.kind === "ended", "T22", `answered ${input.id} without its report`);
				} else if (input.outcome.kind === "cut-short") {
					check(
						(first?.kind === "failed" || first?.kind === "stopped") && first.cutShort.includes(input.id),
						"T22",
						`cut short ${input.id} without its report`,
					);
				}
				if (
					input.outcome.kind === "answered" ||
					input.outcome.kind === "cut-short" ||
					input.outcome.kind === "refused"
				) {
					check(
						confirmedBefore(this.outcomes, input.id, input.outcome.kind, this.receiverEpoch + 1),
						"T22",
						`settled ${input.id} without a receiver confirmation`,
					);
				}
			}
		}
	}

	/** Heal the network, run all finite work and stop at a stable report cursor. */
	heal(): void {
		for (let round = 0; round < 120; round++) {
			this.counts.steps++;
			this.time += 60 * TICK;
			const commits = this.counts.commits;
			while (this.packets.length > 0) this.packet("deliver", 0);
			for (const task of this.caller.tasks.keys()) this.send(task);
			this.send();
			while (this.packets.length > 0) this.packet("deliver", 0);
			for (const task of this.receiver.tasks.keys()) {
				this.sessionAction("answer", task);
				this.lane(task);
			}
			this.notice(0);
			this.checkCaller();
			// Session placement, delivery and a busy retry can each need a round without a store commit.
			if (this.counts.commits === commits && this.atRest()) {
				this.checkAgreement();
				if (this.caller.ended === "gone-back" && this.receiver.state === "gone_back") this.counts.r2Closures++;
				return;
			}
		}
		throw new Violation("T13", "did not come to rest after healing the network");
	}

	private atRest(): boolean {
		if (this.caller.closing !== undefined && this.caller.ended === undefined) return false;
		if (this.caller.ended === undefined) {
			for (const task of this.caller.tasks.values()) if (this.nextTaskRequest(task) !== undefined) return false;
		}
		for (const task of this.receiver.tasks.values()) {
			if (task.kind !== "task") continue;
			if (this.receiver.state !== "active" && task.ending === undefined) return false;
			if (task.state === "accepted" || task.state === "working" || nextWork(task).kind === "stop-session")
				return false;
		}
		for (const item of this.caller.notices.values())
			if (item.phase === "ready" || item.phase === "delivering") return false;
		return true;
	}

	private checkAgreement(): void {
		if (this.caller.ended !== undefined || this.receiver.state !== "active") return;
		const noFurtherPoll = nextReports(this.caller.tasks.values(), this.caller.after, false) === undefined;
		for (const report of this.caller.reports) {
			if (this.receiver.reports[report.number - 1]?.id === report.id) continue;
			const epoch = this.reportEpochs.get(report.id);
			// A page sent before a restore can finish the last task. An idle follower has no further request with which to expose the old cursor.
			check(
				epoch !== undefined && epoch < this.receiverEpoch && noFurtherPoll,
				"T13",
				"caller did not hold a receiver report prefix",
			);
		}
		for (const task of this.caller.tasks.values()) {
			const remote = this.receiver.tasks.get(task.id);
			check(task.state !== "stopping" || task.stop?.phase !== "recorded", "T9", "left an acknowledged stop pending");
			if (remote?.state !== task.state && this.receiverEpoch > 0) {
				if (
					(task.state === "failed" || task.state === "stopped" || task.state === "refused") &&
					confirmedBefore(this.remoteEnds, task.id, task.state, this.receiverEpoch)
				)
					continue;
				// A receipt can be lost from the receiver's backup without changing the report cursor (R2, section 11).
				const lostInput = task.inputs.some(
					(input) =>
						input.phase === "accepted" &&
						confirmedBefore(this.outcomes, input.id, "accepted", this.receiverEpoch) &&
						(remote?.kind !== "task" || !remote.inputs.some((row) => row.id === input.id)),
				);
				if (task.state === "running" && lostInput) continue;
			}
			if (remote === undefined && this.reserved === LINK_MAX_INPUTS) {
				check(
					task.state === "stopped" || task.state === "refused",
					"T22",
					"a full link left an unknown task unsettled",
				);
				continue;
			}
			check(
				remote?.state === task.state,
				"T13",
				`caller says ${task.state} and receiver says ${remote?.state} for ${task.id}`,
			);
		}
	}
}

const deliver: Action = ["deliver"];
const poll: readonly Action[] = [["poll"], deliver, deliver];
const lane = (slot: number, count: number): Action[] => Array.from({ length: count }, () => ["lane", slot]);
const begin = (slot: number): Action[] => [["start", slot], ["send", slot], deliver, deliver];
const working = (slot: number): Action[] => [...begin(slot), ...lane(slot, 6)];

// These schedules put rare transitions on the same seed range as the random schedules.
export const examples: readonly {
	name: string;
	reserved: number;
	steps: readonly Action[];
	expected?: Partial<Counts>;
}[] = [
	{
		name: "T7 T8 T11 recover between placing and recording placement",
		reserved: 0,
		steps: [...begin(1), ...lane(1, 5), ["crash-receiver"], ["lane", 1], ["send", 1], ["answer", 1], ["lane", 1]],
	},
	{
		name: "Q3 T18 a stop overtakes a repeated start",
		reserved: 0,
		steps: [
			["start", 1],
			["send", 1],
			["repeat"],
			["stop", 1],
			["wait", 0, 8],
			["send", 1],
			["deliver", 2],
			["deliver", 2],
			deliver,
			["deliver", 1],
			...lane(1, 6),
		],
	},
	{
		name: "Q6 T20 a stranger's reply leaves an outstanding stop",
		reserved: 0,
		steps: [...working(1), ["stop", 1], ["send", 1], ["stranger"]],
	},
	{
		name: "T3 Q3 a temporarily refused start succeeds after the limit frees up",
		reserved: 0,
		steps: [["tighten"], ...working(1), ...begin(2), ["silent", 1], ["lane", 1]],
	},
	{
		name: "R2 T13 a restored receiver has a different report at the same number",
		reserved: 0,
		expected: { r2Closures: 1 },
		steps: [
			["start", 1],
			["send", 1],
			["repeat"],
			deliver,
			["deliver", 1],
			["poll"],
			["deliver", 1],
			["deliver", 1],
			["restore-receiver"],
			deliver,
			deliver,
			...poll,
		],
	},
	{
		name: "T15 replay a notice after a crash between delivery and acknowledgement",
		reserved: 0,
		steps: [
			...working(1),
			["answer", 1],
			["lane", 1],
			...poll,
			["notice"],
			["notice", 0, 1],
			["crash-caller"],
			["notice"],
		],
	},
	{
		name: "T7 Q3 expiry leaves a permanent refusal after an extension",
		reserved: 0,
		steps: [["expire"], ["start", 1], ["send", 1], ["repeat"], deliver, ["deliver", 1], ["extend"], deliver],
	},
	{
		name: "T13 T20 T22 an acknowledged stop still follows an earlier answer",
		reserved: 0,
		steps: [
			...working(1),
			["answer", 1],
			["lane", 1],
			["follow", 1, 1],
			["stop", 1],
			["send", 1],
			deliver,
			deliver,
			["lane", 1],
			...poll,
		],
	},
	{
		name: "T22 a stop of an unknown task on a full link answers with its outcome",
		reserved: LINK_MAX_INPUTS,
		steps: [["start", 1], ["stop", 1], ["send", 1], deliver, deliver],
	},
	{
		name: "T22 a stop of a refused start answers with the recorded refusal",
		reserved: 0,
		steps: [["expire"], ["start", 1], ["send", 1], deliver, ["lose"], ["stop", 1], ["send", 1], deliver, deliver],
	},
	{
		name: "R2 a restored caller receives reports about a task it never recorded",
		reserved: 0,
		expected: { r2Closures: 1 },
		steps: [...begin(1), ...poll, ["save-caller"], ...begin(2), ["restore-caller"], ...poll, ...poll],
	},
	{
		name: "T8 R2 an unnoticed restore can lose the record of a placement",
		reserved: 0,
		expected: { restoredPlacements: 1, r2Closures: 0 },
		steps: [...begin(1), ["save-receiver"], ...lane(1, 6), ["restore-receiver"], ...lane(1, 6)],
	},
	{
		name: "T8 R2 seed 1084254 places again before the receiver learns of its restore",
		reserved: 0,
		expected: { restoredPlacements: 1, r2Closures: 1 },
		steps: [
			["start", 2],
			["send", 2],
			["start", 3],
			["send", 3],
			["poll"],
			["deliver", 7, 3],
			["lane", 3, 4],
			["lane", 3, 1],
			["start", 1, 4],
			["lose", 7, 4],
			["lane", 3, 1],
			["follow", 2, 4],
			["save-receiver"],
			["send", 2, 1],
			["send", 3, 3],
			["lane", 3, 1],
			["poll", 2, 1],
			["follow", 3, 2],
			["follow", 1, 4],
			["lane", 1, 4],
			["lane", 1, 3],
			["start", 2, 4],
			["deliver", 7, 1],
			["send", 1, 4],
			["stranger", 2, 2],
			["lane", 3, 1],
			["poll", 2, 3],
			["deliver", 6, 2],
			["deliver", 7, 2],
			["restore-receiver"],
			["lose", 0, 4],
			["deliver", 0, 3],
			["lane", 3, 1],
			["crash-caller", 2, 1],
		],
	},
	{
		name: "R2 a restored receiver no longer holds the cursor",
		reserved: 0,
		expected: { r2Closures: 1 },
		steps: [...begin(1), ...poll, ["restore-receiver"], ...poll],
	},
	{
		name: "T8 an uncertain placement fails the task after a session crash",
		reserved: 0,
		steps: [...begin(1), ...lane(1, 5), ["crash-session", 1], ...lane(1, 2), ...poll],
	},
	{
		name: "R2 a caller's old stop arrives after the caller loses its record of asking",
		reserved: 0,
		expected: { r2Closures: 1 },
		steps: [["start", 1], ["save-caller"], ["stop", 1], ["send", 1], ["restore-caller"]],
	},
	{
		name: "T9 a repeated stop reaches a receiver that lost the original receipt and report",
		reserved: 0,
		steps: [["start", 1], ["stop", 1], ["send", 1], deliver, deliver, ["restore-receiver"]],
	},
	{
		name: "R2 detects work on a refused follow-up after a restore",
		reserved: 0,
		expected: { r2Closures: 1 },
		steps: [
			...working(1),
			["answer", 1],
			["lane", 1],
			...poll,
			["save-receiver"],
			["follow", 1, 1],
			["send", 1],
			["repeat"],
			["expire"],
			deliver,
			["deliver", 1],
			["restore-receiver"],
			deliver,
			["lose"],
		],
	},
	{
		name: "T13 seed 1523609 keeps a refusal the receiver confirmed before its restore",
		reserved: 0,
		steps: [
			["start", 1],
			["start", 2],
			["send", 2],
			["start", 3],
			["stop", 1, 1],
			["send", 3, 4],
			["send", 1, 3],
			["poll", 2, 4],
			["deliver", 2, 3],
			["lane", 2, 4],
			["expire", 3, 4],
			["deliver", 6, 3],
			["crash-asker", 2, 4],
			["follow", 3, 4],
			["deliver", 0, 3],
			["send", 1, 4],
			["crash-caller", 1, 3],
			["send", 2, 3],
			["poll", 1, 4],
			["deliver", 1, 4],
			["repeat", 5, 2],
			["deliver", 4, 4],
			["stop", 3, 2],
			["send", 1, 4],
			["restore-receiver"],
			["send", 3, 3],
			["deliver", 3, 1],
			["deliver", 4, 2],
			["deliver", 6, 3],
			["send", 2, 1],
		],
	},
	{
		name: "T20 seed 2017195 keeps a confirmed stop when the restored receiver refuses the start",
		reserved: 0,
		steps: [
			["start", 2],
			["send", 2],
			["poll"],
			["repeat", 1, 1],
			["stop", 2, 2],
			["send", 2, 3],
			["deliver", 3, 4],
			["repeat", 4, 3],
			["lane", 1, 4],
			["poll", 1, 1],
			["deliver", 7, 4],
			["poll", 2, 3],
			["restore-receiver"],
			["lane", 1, 1],
			["send", 2, 1],
			["expire", 1, 3],
		],
	},
];

const choices: readonly ActionName[] = [
	"start",
	"start",
	"follow",
	"follow",
	"stop",
	"send",
	"send",
	"send",
	"send",
	"poll",
	"poll",
	"deliver",
	"deliver",
	"deliver",
	"deliver",
	"deliver",
	"deliver",
	"lose",
	"repeat",
	"stranger",
	"lane",
	"lane",
	"lane",
	"lane",
	"lane",
	"lane",
	"answer",
	"silent",
	"fail",
	"write",
	"notice",
	"notice",
	"crash-caller",
	"crash-receiver",
	"crash-session",
	"crash-asker",
	"expire",
	"extend",
	"tighten",
	"loosen",
];

export const SEEDS = 2_000;

export function schedule(seed: number): { steps: readonly Action[]; reserved: number } {
	const example = examples[seed];
	if (example !== undefined) return example;
	let state = (seed ^ 0x9e3779b9) >>> 0;
	const pick = (size: number): number => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) % size;
	};
	const steps: Action[] = [...begin(1), ["start", 2], ["send", 2], ["start", 3], ["send", 3], ["poll"]];
	const events = 96;
	for (let index = 0; index < events; index++) {
		const kind = choices[pick(choices.length)];
		const slot =
			kind === "deliver" || kind === "repeat" || kind === "lose" || kind === "stranger" ? pick(8) : 1 + pick(3);
		steps.push([kind, slot, 1 + pick(4)]);
	}
	switch (pick(7)) {
		case 0:
			steps.splice(25, 0, ["save-caller"]);
			steps.splice(75, 0, ["restore-caller"]);
			break;
		case 1:
			steps.splice(25, 0, ["save-receiver"]);
			steps.splice(75, 0, ["restore-receiver"]);
			break;
		case 2:
			steps.splice(85, 0, ["close"]);
			break;
		case 3:
			steps.splice(85, 0, ["revoke"]);
			break;
	}
	return { steps, reserved: 0 };
}

export function simulate(steps: readonly Action[], reserved: number, mutation?: Mutation): Counts {
	const world = new World(mutation, reserved);
	for (const step of steps) world.act(step);
	world.heal();
	return world.counts;
}

/** Drop contiguous chunks, down to single steps, while the same invariant still fails. */
export function minimise(
	steps: readonly Action[],
	reserved: number,
	error: unknown,
	mutation?: Mutation,
): readonly Action[] {
	let result = steps;
	const message = error instanceof Error ? error.message : String(error);
	for (let size = Math.ceil(result.length / 2); size > 0; size = Math.floor(size / 2)) {
		for (let start = 0; start < result.length; ) {
			const reduced = [...result.slice(0, start), ...result.slice(start + size)];
			try {
				simulate(reduced, reserved, mutation);
			} catch (failure) {
				if (failure instanceof Error && failure.message === message) {
					result = reduced;
					start = 0;
					continue;
				}
			}
			start += size;
		}
	}
	return result;
}

export function runSeed(seed: number): Counts {
	const { steps, reserved } = schedule(seed);
	try {
		return simulate(steps, reserved);
	} catch (error) {
		const minimal = minimise(steps, reserved, error);
		throw new Error(`Seed ${seed} (${reserved} reserved records). Minimised schedule: ${JSON.stringify(minimal)}`, {
			cause: error,
		});
	}
}
