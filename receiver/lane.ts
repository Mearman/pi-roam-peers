import {
	type Context,
	type Ctx,
	epochOf,
	type Host,
	NO_TIME,
	type PiRoamPrincipal,
	reportError,
	SessionId,
	type Static,
	sleep,
	type ThingId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { compile } from "@earendil-works/pi-schema";
import { nextWork } from "../core/receiver-task.ts";
import { type RestLook, taskSessions } from "./session.ts";
import { IncomingStore } from "./store.ts";
import type { LaneEvent, LaneRow, TaskKey } from "./task-records.ts";

type Key = Static<typeof TaskKey>;
type Row = Static<typeof LaneRow>;
type Event = Static<typeof LaneEvent>;
type Started = Extract<Row["metadata"], { kind: "task" }>;
type HandedOn = Extract<Event, { op: "handed-on" }>["tasks"];
type Sessions = ReturnType<typeof taskSessions>;

const isSession = compile(SessionId).check;
const isConversation = compile(ConversationKey).check;
const CHECK_INTERVAL_MS = 1000;

/** Operations supplied by the caller's onward-work tracker. Open work and undelivered outcomes include helpers. */
export type OnwardWork = {
	helpers: NonNullable<Parameters<typeof taskSessions>[3]>;
	open: Parameters<typeof taskSessions>[1];
	outcomes: (session: SessionId, ctx: Context) => Promise<HandedOn>;
	stop: (session: SessionId, ctx: Context) => Promise<void>;
};

const noOnwardWork: OnwardWork = {
	helpers: () => [],
	open: () => 0,
	outcomes: async () => [],
	stop: async () => {},
};

export type LaneBoundary =
	| RestLook
	| Event["op"]
	| "start"
	| "input"
	| "stop"
	| "session-created"
	| "before-send"
	| "sent"
	| "before-outcome"
	| "session-stopped"
	| "reports-wait";
export type LaneHook = (boundary: LaneBoundary, key: Key, ctx: Context) => void | Promise<void>;

/** One worker per incoming task. The hook is only supplied by the crash tests. */
export function receiverLane(
	host: Host<PiRoamPrincipal>,
	ctx: Ctx<PiRoamPrincipal>,
	notifyReports: (thing: ThingId) => void,
	hook?: LaneHook,
	onward: OnwardWork = noOnwardWork,
) {
	const sessions = taskSessions(host, onward.open, ctx, onward.helpers);
	type Worker = { key: Key; interrupt?: AbortController; requested: boolean };
	const workers = new Map<string, Worker>();
	const locks = new Map<string, Promise<void>>();
	const address = ({ thing, task }: Key) => JSON.stringify([thing, task]);
	const store = () => ctx.get(IncomingStore, {});

	async function serial<T>(key: Key, act: () => Promise<T>): Promise<T> {
		const id = address(key);
		const previous = locks.get(id);
		const done = Promise.withResolvers<void>();
		locks.set(id, done.promise);
		try {
			await previous;
			return await act();
		} finally {
			done.resolve();
			if (locks.get(id) === done.promise) locks.delete(id);
		}
	}

	async function boundary(name: LaneBoundary, key: Key): Promise<void> {
		await hook?.(name, key, ctx);
		ctx.abortSignal?.throwIfAborted();
	}

	async function record(key: Key, event: Event, generation?: number): Promise<void> {
		const incoming = await store();
		if (await incoming.taskEvent({ ...key, event, generation }, ctx)) {
			notifyReports(key.thing);
			await boundary(event.op, key);
		}
	}

	async function load(key: Key): Promise<Row | null> {
		return (await store()).laneRow(key, ctx);
	}

	async function linkName(thing: ThingId): Promise<string> {
		const things = await ctx.get(Things, {});
		const name = await things.nameOf({ thing }, ctx);
		if (name === null) throw new Error("The incoming task's link has no name");
		return name;
	}

	async function discard(candidate: Parameters<Sessions["remove"]>[0]): Promise<void> {
		try {
			await sessions.remove(candidate);
		} catch (error) {
			ctx.abortSignal?.throwIfAborted();
			reportError("mearman.peers: cannot remove a stray task session", error, ctx);
		}
	}

	async function make(key: Key, row: Row, task: Started): Promise<void> {
		if (task.session.phase === "none") {
			await record(key, { op: "making-session" });
			return;
		}
		let session: SessionId;
		try {
			session = await sessions.make({
				place: row.place,
				person: row.person,
				name: await linkName(key.thing),
				task: key.task,
				taskName: task.name,
			});
		} catch (error) {
			ctx.abortSignal?.throwIfAborted();
			reportError("mearman.peers: cannot make the incoming task's session", error, ctx);
			await record(key, { op: "failed", reason: "no-session" });
			return;
		}
		await boundary("session-created", key);
		const conversation = await sessions.conversation(session);
		await record(key, { op: "session-made", session, conversation });
		const current = await load(key);
		if (current?.metadata.kind !== "task" || current.metadata.session.phase !== "made") {
			await discard({ place: row.place, session, task: key.task });
		}
	}

	async function takeOver(key: Key, target: Target, cause: "written" | "stopped" | "archived" | "removed") {
		if (cause === "written") {
			await record(key, { op: "handed-on", tasks: await onward.outcomes(target.session, ctx) });
			await record(key, { op: "taken-over", cause });
		} else {
			await record(key, { op: "taken-over", cause });
		}
	}

	async function place(
		key: Key,
		target: Target,
		input: Extract<Row["inputs"][number], { phase: "held" | "placing" }>,
	): Promise<string | undefined> {
		const status = await sessions.takeover(target);
		if (status !== undefined) {
			await takeOver(key, target, status.reason);
			return;
		}
		if (input.phase === "held") {
			const answeredAt = await sessions.newest(target.session, target.conversation);
			await record(key, { op: "placing", input: input.id, answeredAt });
		}
		await boundary("before-send", key);

		const sent = await serial(key, async () => {
			const current = await load(key);
			if (
				current === null ||
				current.ended ||
				current.metadata.kind !== "task" ||
				current.metadata.ending !== undefined
			) {
				return false;
			}
			if (!current.inputs.some((item) => item.id === input.id && item.phase === "placing")) return false;
			const missing = await sessions.missing(target.session);
			if (missing !== undefined) {
				await takeOver(key, target, missing.reason);
				return false;
			}
			try {
				await sessions.place({
					...target,
					input: input.id,
					text: input.text,
					from: { link: current.link, task: key.task, name: await linkName(key.thing) },
				});
			} catch (error) {
				ctx.abortSignal?.throwIfAborted();
				const unavailable = await sessions.missing(target.session);
				if (unavailable === undefined) {
					reportError("mearman.peers: cannot reconcile the incoming input", error, ctx);
					await record(key, { op: "placement-unknown", input: input.id });
				} else {
					await takeOver(key, target, unavailable.reason);
				}
				return "unclear";
			}
			return "sent";
		});
		if (sent === "unclear") return undefined;
		if (!sent) return input.phase === "held" ? input.id : undefined;
		await boundary("sent", key);
		await record(key, { op: "placed", input: input.id });
		return undefined;
	}

	async function wait(
		key: Key,
		row: Row,
		task: Started,
		target: Target,
		worker: { interrupt?: AbortController },
	): Promise<void> {
		if (task.awaitingSettlement) {
			await record(key, { op: "handed-on", tasks: await onward.outcomes(target.session, ctx) });
			await sleep(CHECK_INTERVAL_MS, ctx);
			return;
		}
		const placed = row.inputs.find((item) => item.phase === "placed");
		if (placed === undefined) {
			const status = await sessions.takeover(target);
			if (status !== undefined) await takeOver(key, target, status.reason);
			else await sleep(CHECK_INTERVAL_MS, ctx);
			return;
		}

		const controller = new AbortController();
		worker.interrupt = controller;
		const signal =
			ctx.abortSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, ctx.abortSignal]);
		try {
			const current = await load(key);
			if (current?.ended !== false || current.metadata.kind !== "task" || current.metadata.ending !== undefined)
				return;
			const read = async () => {
				const delivery = (await load(key))?.delivery;
				return delivery?.held.length === 0 ? delivery.generation : undefined;
			};
			// Capture the delivery generation before the first onward-work look and compare it after the session look.
			const generation = await read();
			if (generation === undefined) {
				await sleep(CHECK_INTERVAL_MS, withAbortSignal(signal, ctx));
				return;
			}
			const outcome = await sessions.rest(
				{ ...target, since: placed.answeredAt === undefined ? NO_TIME : epochOf(placed.answeredAt) },
				withAbortSignal(signal, ctx),
				async () => (await read()) === generation,
				hook === undefined ? undefined : (look) => boundary(look, key),
			);
			if (outcome.kind === "taken-over") {
				await takeOver(key, target, outcome.reason);
			} else if (outcome.kind !== "changed") {
				await boundary("before-outcome", key);
				await record(key, { op: "came-to-rest", input: placed.id, outcome }, generation);
			}
		} catch (error) {
			if (!controller.signal.aborted) throw error;
		} finally {
			worker.interrupt = undefined;
		}
	}

	async function run(worker: Worker): Promise<void> {
		const { key } = worker;
		let named: SessionId | undefined;
		let knownUnplaced: string | undefined;
		while (!ctx.abortSignal?.aborted) {
			worker.requested = false;
			const row = await load(key);
			if (row?.metadata.kind !== "task") return;
			const task = row.metadata;
			const work = nextWork({ ...task, refusedInputs: {}, inputs: row.inputs });
			if (work.kind === "nothing") return;
			if (row.ended && task.ending === undefined) {
				await record(key, { op: "ended" });
				continue;
			}
			if (work.kind === "make-session") {
				await make(key, row, task);
				continue;
			}
			const target = sessionTarget(task);
			if (named !== target.session && (await sessions.missing(target.session)) === undefined) {
				await sessions.named(target.session, key.task);
				named = target.session;
			}
			switch (work.kind) {
				case "place":
					knownUnplaced = await place(key, target, work.input);
					break;
				case "wait":
					await wait(key, row, task, target, worker);
					break;
				case "stop-session":
					if (work.scope === "all") {
						if (row.delivery.held.length > 0) {
							await sleep(CHECK_INTERVAL_MS, ctx);
							break;
						}
						if ((await sessions.takeover(target))?.reason === "written") {
							await takeOver(key, target, "written");
							break;
						}
						await sessions.stop(target);
						await boundary("session-stopped", key);
					}
					await onward.stop(target.session, ctx);
					await record(key, { op: "handed-on", tasks: await onward.outcomes(target.session, ctx) });
					await record(key, { op: "stop-done", unplaced: knownUnplaced });
					break;
			}
		}
	}

	function wake(key: Key, interrupt = false): void {
		const id = address(key);
		const existing = workers.get(id);
		if (existing !== undefined) {
			existing.requested = true;
			if (interrupt) existing.interrupt?.abort();
			return;
		}
		const worker: Worker = { key, requested: false };
		workers.set(id, worker);
		void (async () => {
			try {
				await run(worker);
			} catch (error) {
				if (!ctx.abortSignal?.aborted) reportError("mearman.peers: incoming task lane failed", error, ctx);
			} finally {
				workers.delete(id);
				if (worker.requested && !ctx.abortSignal?.aborted) wake(key);
			}
		})();
	}

	return {
		serial,
		wake,
		endLink(thing: ThingId): void {
			for (const worker of workers.values()) {
				if (worker.key.thing === thing) worker.interrupt?.abort();
			}
		},
		async recover(): Promise<void> {
			const index = await (await store()).laneIndex(ctx);
			const kept = new Set(index.sessions);
			for (const [place, intents] of Map.groupBy(index.making, ({ place }) => place)) {
				const tasks = new Set(intents.map(({ task }) => task));
				for (const candidate of await sessions.strays(place, tasks)) {
					if (!kept.has(candidate.session)) await discard(candidate);
				}
			}
			for (const key of index.tasks) wake(key);
		},
	};
}

type Target = Parameters<Sessions["stop"]>[0];

function sessionTarget(task: Started): Target {
	const { session } = task;
	if (session.phase !== "made" || !isSession(session.id) || !isConversation(session.conversation)) {
		throw new Error("The incoming task has no recorded session and conversation");
	}
	return { session: session.id, conversation: session.conversation };
}
