import { createHash, randomUUID } from "node:crypto";
import {
	and,
	arr,
	bool,
	type Ctx,
	eq,
	evolveTable,
	gt,
	int,
	json,
	ne,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	query,
	SessionId,
	type Static,
	type StoreSelf,
	str,
	type TableOf,
	ThingId,
	type Tx,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { compile } from "@earendil-works/pi-schema";
import { FIRST_TASK, type ReachedSession, type TaskOrigin } from "../caller/chain.ts";
import {
	type IncomingEnd,
	type IncomingTask,
	TASK_PAGE_SIZE,
	type TaskDetails,
	type TaskDetailsRequest,
	type TaskInput,
} from "../contract.ts";
import { PAGE_MAX_BYTES } from "../core/limits.ts";
import {
	nextWork,
	type ReceiverEvent,
	type ReceiverInput,
	type ReceiverLink,
	type ReceiverTask,
	step,
} from "../core/receiver-task.ts";
import { type Report, ReportSchema, type TaskRequestSchema, type Terms, TermsSchema, VERSIONS } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import type { MarkTransactions } from "./mark.ts";
import type { IncomingRow, Links } from "./store.ts";
import {
	DeliveryState,
	HeldInput,
	type LaneEvent,
	type LaneRow,
	RefusedInput,
	TaskKey,
	TaskKeyFields,
	TaskMetadata,
} from "./task-records.ts";

const ThingField = { thing: ThingId };

export type EndLink = (tx: Tx, thing: ThingId, why: Static<typeof IncomingEnd>) => Promise<IncomingRow | undefined>;

const Tallies = peersPlugin.table("incoming-tallies", {
	version: 1,
	columns: { ...ThingField, ids: int(), unfinished: int(), reports: int() },
	key: ["thing"],
});
const TasksV1 = peersPlugin.table("incoming-tasks", {
	version: 1,
	columns: {
		...TaskKeyFields,
		metadata: json(TaskMetadata, { version: 1 }),
		delivery: json(DeliveryState, { version: 1 }),
	},
	key: ["thing", "task"],
});
const TasksV2 = evolveTable(TasksV1, (edit) =>
	edit
		.add("recorded", bool({ default: false }))
		.add("askedAt", int({ default: 0 }))
		.add("endedAt", opt(int()))
		.add("revision", int({ default: 0 }))
		.rows(({ metadata }) => ({ recorded: metadata.kind === "task" }))
		.index("by_asked", ["thing", "recorded", "askedAt"]),
);

const Tasks = evolveTable(TasksV2, (edit) =>
	edit
		.add("session", str({ default: "" }))
		.rows(({ metadata }) => ({ session: taskSession(metadata) }))
		.index("by_session", ["session", "thing", "task"]),
);

/** Uses by_asked to read accepted tasks, newest first, with the task key breaking ties. */
export const newestIncomingTasks = ({ thing }: { thing: ThingId }) =>
	query(Tasks)
		.where((row) => and(eq(row.thing, thing), eq(row.recorded, true)))
		.orderBy((row) => row.askedAt, "desc");

const InputsV1 = peersPlugin.table("incoming-inputs", {
	version: 1,
	columns: {
		...TaskKeyFields,
		position: int(),
		id: str(),
		input: opt(json(HeldInput, { version: 1 })),
		refusal: opt(json(RefusedInput, { version: 1 })),
	},
	key: ["thing", "task", "position"],
	indexes: { by_id: ["thing", "id"] },
});
const Inputs = evolveTable(InputsV1, (edit) =>
	edit
		.add("answered", bool({ default: false }))
		.rows(({ input }) => ({ answered: input?.phase === "answered" }))
		.index("by_answered", ["thing", "task", "answered"]),
);
const Reports = peersPlugin.table("incoming-reports", {
	version: 1,
	columns: { ...ThingField, number: int(), id: str(), report: json(ReportSchema, { version: 1 }) },
	key: ["thing", "number"],
});
const History = peersPlugin.table("receiver-history", {
	version: 1,
	columns: { key: str(), firstTaskAt: int() },
	key: ["key"],
});
const Origins = peersPlugin.table("chain-origins", {
	version: 1,
	columns: { session: SessionId, thing: ThingId, task: str(), at: int(), crossed: int(), ended: bool() },
	key: ["session"],
});
const Reach = peersPlugin.table("chain-reach", {
	version: 1,
	columns: { session: SessionId, roots: json(arr(SessionId), { version: 1 }), unknown: bool() },
	key: ["session"],
});
const isConversation = compile(ConversationKey).check;
export const Access = oneOf("allowed", "not_allowed", "unavailable");
export const DeliveryKey = obj({ ...TaskKeyFields, input: str(), delivery: str() });
export const ReportCursor = obj({ number: int(), id: str() });
export const ReportPage = obj({
	state: oneOf("active", "revoked", "gone_back"),
	terms: TermsSchema,
	reports: arr(ReportSchema),
});
export const LaneIndex = obj({
	making: arr(obj({ place: WorkspaceId, task: str() })),
	sessions: arr(str()),
	tasks: arr(TaskKey),
});
/** Terms are taken from the link row read by the deciding transaction. */
function termsOf(row: IncomingRow, link: NonNullable<IncomingRow["link"]>): Terms {
	return { limits: row.limits, expiresAt: link.expiresAt, revision: link.revision, versions: [...VERSIONS] };
}

function linkState(link: NonNullable<IncomingRow["link"]>): ReceiverLink["state"] {
	if (link.ended === "gone-back") return "gone_back";
	if (link.ended !== undefined) return "revoked";
	return link.pending === undefined ? "active" : "waiting";
}

const emptyDelivery = { generation: 0, held: [] };

type TaskAddress = Static<typeof TaskKey>;
type Metadata = Static<typeof TaskMetadata>;
function taskSession(metadata: Metadata): string {
	return metadata.kind === "task" && metadata.session.phase === "made" ? metadata.session.id : "";
}

type InputRefusal = Static<typeof RefusedInput>;
type LocalEvent = Static<typeof LaneEvent>;
const isSession = compile(SessionId).check;

function viewTask({
	task,
	metadata,
	askedAt,
	endedAt,
	revision,
}: {
	task: string;
	metadata: Metadata;
	askedAt: number;
	endedAt?: number;
	revision: number;
}): IncomingTask {
	if (metadata.kind !== "task") throw new Error("An incoming task view needs an accepted start.");
	const { state, asker, ending, session, handedOn, awaitingSettlement } = metadata;
	const shownState = ending?.kind === "stopped" && state !== "stopped" ? "stopping" : state;
	const left = handedOn.pending + handedOn.left.length;
	return {
		task,
		state: shownState,
		claimedAsker: asker,
		askedAt,
		revision,
		...(endedAt === undefined ? {} : { endedAt }),
		...(session.phase === "made" && isSession(session.id) ? { session: session.id } : {}),
		...(ending?.kind === "stopped" && state === "stopped" ? { stoppedBy: ending.by } : {}),
		...(ending?.kind === "failed" && state === "failed" ? { failure: ending.reason } : {}),
		...(endedAt !== undefined && left > 0
			? { handedOn: awaitingSettlement ? { pending: left, at: endedAt } : { left, at: endedAt } }
			: {}),
	};
}

function shownInput({ id, text, ...input }: Static<typeof HeldInput>): TaskInput {
	if (input.phase === "answered") {
		const reply = input.outcome;
		return "answer" in reply
			? { id, text, state: "answered", answer: reply.answer, cut: reply.cut }
			: { id, text, state: "answered", silent: true };
	}
	return {
		id,
		text,
		state: input.phase === "cut-short" || input.phase === "dropped" ? input.phase : "accepted",
	};
}

export function taskRecords(
	self: StoreSelf<PiRoamPrincipal>,
	mark: MarkTransactions,
	links: TableOf<typeof Links>,
	linkTable: typeof Links,
	linkEnded: (thing: IncomingRow["thing"]) => void,
	endLink: EndLink,
) {
	const tallies = self.table(Tallies);
	const tasks = self.table(Tasks);
	const inputs = self.table(Inputs);
	const reports = self.table(Reports);
	const history = self.table(History);
	const origins = self.table(Origins);
	const reached = self.table(Reach);

	async function saveOrigin(tx: Tx, key: TaskAddress, task: Metadata, now: number): Promise<void> {
		if (task.kind !== "task" || task.session.phase !== "made") return;
		if (!isSession(task.session.id)) throw new Error("The task session has an invalid id.");
		const session = task.session.id;
		const previous = await tx.get(origins, { session });
		const ended = task.ending !== undefined || task.state === "failed" || task.state === "stopped";
		if (previous?.ended === ended) return;
		const origin: TaskOrigin = { ...key, session, at: previous?.at ?? now, crossed: task.crossed, ended };
		tx.put(origins, origin);
	}

	const readInputs = (tx: Tx, key: TaskAddress) =>
		tx.rows(
			inputs,
			query(Inputs)
				.where((row) => and(eq(row.thing, key.thing), eq(row.task, key.task)))
				.orderBy((row) => row.position, "asc"),
		);

	/** Finds the received task for this session, or blocks delivery when ancestry cannot name one owner. */
	async function receivedTaskOf(tx: Tx, session: SessionId): Promise<TaskAddress | "blocked" | undefined> {
		const observed = await tx.get(reached, { session });
		if (observed?.unknown === true || (observed !== undefined && observed.roots.length > 1)) return "blocked";
		const root = observed?.roots[0];
		if (root !== undefined) {
			const origin = await tx.get(origins, { session: root });
			return origin === undefined ? "blocked" : { thing: origin.thing, task: origin.task };
		}
		for await (const { thing, task } of tx.rows(
			tasks,
			query(Tasks).where((row) => eq(row.session, session)),
		)) {
			return { thing, task };
		}
		return undefined;
	}

	async function readTask(tx: Tx, key: TaskAddress, metadata: Metadata): Promise<ReceiverTask> {
		const accepted: ReceiverInput[] = [];
		const refused: [string, InputRefusal][] = [];
		for await (const row of readInputs(tx, key)) {
			if (row.input !== undefined) accepted.push(row.input);
			if (row.refusal !== undefined) refused.push([row.id, row.refusal]);
		}
		const refusedInputs = Object.fromEntries(refused);
		if (metadata.kind === "task") return { ...metadata, refusedInputs, inputs: accepted };
		return { ...metadata, refusedInputs };
	}

	async function idUsedElsewhere(tx: Tx, key: TaskAddress, id: string): Promise<boolean> {
		if (id !== key.task && (await tx.get(tasks, { thing: key.thing, task: id })) !== undefined) return true;
		const matches = await tx.page(
			inputs,
			query(Inputs).where((row) => and(eq(row.thing, key.thing), eq(row.id, id))),
			1,
		);
		return matches.items.some((row) => row.task !== key.task);
	}

	async function apply(
		tx: Tx,
		key: TaskAddress,
		row: IncomingRow,
		link: NonNullable<IncomingRow["link"]>,
		event: ReceiverEvent,
		now: number,
		access: ReceiverLink["access"],
		generation?: number,
	) {
		const existing = await tx.get(tasks, key);
		const delivery = existing?.delivery ?? emptyDelivery;
		if (event.op === "came-to-rest" && (delivery.generation !== generation || delivery.held.length > 0)) {
			return { changed: false, answer: undefined };
		}
		const before = existing === undefined ? undefined : await readTask(tx, key, existing.metadata);
		const count = (await tx.get(tallies, { thing: key.thing })) ?? {
			thing: key.thing,
			ids: 0,
			unfinished: 0,
			reports: 0,
		};
		const {
			task,
			reports: emitted,
			answer,
		} = step(
			{
				terms: termsOf(row, link),
				state: linkState(link),
				access,
				expired: link.expired,
				unfinished: count.unfinished,
				idCount: count.ids,
				nextReportNumber: count.reports + 1,
			},
			before,
			{ ...event, reportIds: [randomUUID(), randomUUID()] },
			now,
		);
		if (task === undefined || task === before) return { changed: false, answer };

		const refusedInputs = Object.entries(task.refusedInputs);
		const accepted = task.kind === "task" ? task.inputs : [];
		const previousInputs = before?.kind === "task" ? before.inputs : [];
		for (const [position, input] of accepted.entries()) {
			if (input === previousInputs[position]) continue;
			tx.put(inputs, { ...key, position, id: input.id, input, answered: input.phase === "answered" });
		}
		// Accepted inputs grow from zero. Refusals use negative positions so neither grows over the other.
		for (const [index, [id, refusal]] of refusedInputs.entries()) {
			if (before?.refusedInputs[id] !== undefined) continue;
			tx.put(inputs, { ...key, position: -index - 1, id, refusal, answered: false });
		}
		const { refusedInputs: _refusedInputs, ...state } = task;
		let metadata: Metadata;
		if (state.kind === "task") {
			const { inputs: _inputs, handedOn, ...fields } = state;
			metadata = { ...fields, handedOn: { ...handedOn, left: [...handedOn.left] } };
		} else {
			metadata = state;
		}
		const finish = emitted.find(({ kind }) => kind === "stopped" || kind === "failed");
		tx.put(tasks, {
			...key,
			metadata,
			delivery,
			session: taskSession(metadata),
			recorded: metadata.kind === "task",
			askedAt: existing?.askedAt ?? now,
			endedAt: finish?.at ?? existing?.endedAt,
			revision: (existing?.revision ?? 0) + 1,
		});
		await saveOrigin(tx, key, metadata, now);
		const counted = (item: ReceiverTask | undefined) =>
			item?.state === "accepted" || item?.state === "working" ? 1 : 0;
		const newTask = Number(before === undefined);
		const newRefusals = refusedInputs.length - Object.keys(before?.refusedInputs ?? {}).length;
		// The first accepted input has the task's id, so it has already counted as a task record.
		const newFollowUps = Math.max(0, accepted.length - 1) - Math.max(0, previousInputs.length - 1);
		tx.put(tallies, {
			...count,
			ids: count.ids + newTask + newRefusals + newFollowUps,
			unfinished: count.unfinished + counted(task) - counted(before),
			reports: count.reports + emitted.length,
		});
		for (const report of emitted) tx.put(reports, { thing: key.thing, number: report.number, id: report.id, report });
		if (
			event.op === "start" &&
			before === undefined &&
			task.kind === "task" &&
			(await tx.get(history, FIRST_TASK)) === undefined
		) {
			tx.put(history, { ...FIRST_TASK, firstTaskAt: now });
		}
		return { changed: true, answer };
	}

	/** Records stops in the link-ending transaction. Workers perform the session side effects after commit. */
	async function stopTasks(tx: Tx, thing: IncomingRow["thing"]): Promise<void> {
		const row = await tx.get(links, { thing });
		if (row?.link === undefined) throw new Error("Cannot stop tasks without their link");
		for await (const { task, metadata } of tx.rows(
			tasks,
			query(Tasks).where((each) => eq(each.thing, thing)),
		)) {
			if (metadata.kind !== "task" || metadata.ending !== undefined) continue;
			await apply(tx, { thing, task }, row, row.link, { op: "ended" }, Date.now(), "allowed");
		}
	}

	async function* restoredSessions(tx: Tx) {
		for await (const { thing, metadata } of tx.rows(tasks, query(Tasks))) {
			if (metadata.kind !== "task" || metadata.session.phase !== "made") continue;
			if ((await tx.get(links, { thing }))?.link?.ended !== "restored") continue;
			yield { ...metadata, session: metadata.session };
		}
	}

	return {
		async restoreSessions(tx: Tx) {
			const blocked = new Set<string>();
			const targets = [];
			for await (const metadata of restoredSessions(tx)) {
				const { session } = metadata;
				blocked.add(session.id);
				if (nextWork({ ...metadata, inputs: [], refusedInputs: {} }).kind !== "stop-session") continue;
				if (!isSession(session.id) || !isConversation(session.conversation)) {
					throw new Error("The restored task has no recorded session and conversation");
				}
				targets.push({ session: session.id, conversation: session.conversation });
			}
			return { blocked, targets };
		},
		stopTasks,
		restoreTaskTimes: async (tx: Tx, thing: ThingId): Promise<void> => {
			const legacy = newestIncomingTasks({ thing }).where((row) => eq(row.askedAt, 0));
			if ((await tx.page(tasks, legacy, 1)).items.length === 0) return;
			for await (const { report } of tx.rows(
				reports,
				query(Reports).where((row) => eq(row.thing, thing)),
			)) {
				if (report.kind !== "accepted" && report.kind !== "stopped" && report.kind !== "failed") continue;
				const key = { thing, task: report.task };
				const row = await tx.get(tasks, key);
				if (row === undefined || !row.recorded) continue;
				if (report.kind === "accepted" && row.askedAt === 0) tx.put(tasks, { ...row, askedAt: report.at });
				if (report.kind !== "accepted" && row.endedAt === undefined) tx.put(tasks, { ...row, endedAt: report.at });
			}
		},
		facts: { origins: self.cache(origins, {}), history: self.cache(history, {}) },
		recoverOrigins: (ctx: Ctx) =>
			mark.write(async (tx) => {
				const first = (await tx.get(history, FIRST_TASK))?.firstTaskAt;
				for await (const { thing, task, metadata } of tx.rows(tasks, query(Tasks))) {
					await saveOrigin(tx, { thing, task }, metadata, first ?? Date.now());
				}
			}, ctx),
		remove(tx: Tx, thing: IncomingRow["thing"]): void {
			tx.delete(tallies, { thing });
			tx.deleteWhere(tasks, (row) => eq(row.thing, thing));
			tx.deleteWhere(inputs, (row) => eq(row.thing, thing));
			tx.deleteWhere(reports, (row) => eq(row.thing, thing));
		},
		methods: {
			taskViews: self.queries(
				tasks,
				{ map: viewTask, reads: ["task", "metadata", "askedAt", "endedAt", "revision"] },
				{ at: newestIncomingTasks },
			),
			taskDetails: ({ after, ...key }: TaskAddress & TaskDetailsRequest, ctx: Ctx): Promise<TaskDetails | null> =>
				mark.read(async (tx) => {
					const row = await tx.get(tasks, key);
					if (row?.metadata.kind !== "task") return null;
					const { metadata } = row;
					const first = (await tx.get(inputs, { ...key, position: 0 }))?.input;
					if (first === undefined) throw new Error("An incoming task has no first input.");
					const records = query(Inputs).where(({ thing, task }) => and(eq(thing, key.thing), eq(task, key.task)));
					const answer = records.where((row) => eq(row.answered, true)).orderBy((row) => row.position, "desc");
					const newest = (await tx.page(inputs, answer, 1)).items[0]?.input;
					// The wire keeps refused inputs separately and has no text or timestamp for them.
					const followUps = records.where((row) => ne(row.position, 0));
					const remaining = after === undefined ? followUps : followUps.where((row) => gt(row.position, after));
					const { items, next } = await tx.page(inputs, remaining, TASK_PAGE_SIZE);
					const last = items.at(-1);
					return {
						first: shownInput(first),
						followUps: items.map(({ id, input, refusal }): TaskInput => {
							if (input !== undefined) return shownInput(input);
							if (refusal === undefined) throw new Error("An incoming input has no record.");
							return { id, state: "refused", refusal: refusal.reason };
						}),
						...(metadata.name === undefined ? {} : { name: metadata.name }),
						...(newest === undefined ? {} : { lastAnswer: shownInput(newest) }),
						...(next !== undefined && last !== undefined ? { moreAfter: last.position } : {}),
					};
				}, ctx),
			rememberReaches: (observed: ReachedSession[], ctx: Ctx) =>
				mark.write(async (tx) => {
					for (const row of observed) {
						const known = await tx.get(reached, { session: row.session });
						const roots = [...new Set([...(known?.roots ?? []), ...row.roots])];
						const unknown = known?.unknown === true || row.unknown;
						if (known?.roots.length === roots.length && known.unknown === unknown) continue;
						tx.put(reached, { session: row.session, roots, unknown });
					}
					return null;
				}, ctx),
			taskRequest: (
				{
					thing,
					id,
					request,
					access,
				}: {
					thing: IncomingRow["thing"];
					id: string;
					request: Static<typeof TaskRequestSchema>;
					access: Static<typeof Access>;
				},
				ctx: Ctx,
			) =>
				mark.write(async (tx) => {
					const row = await tx.get(links, { thing });
					const link = row?.link;
					if (row === undefined || link?.id !== id) return null;
					const now = Date.now();
					const updated = { ...link, expired: link.expired || (request.op !== "stop" && now >= link.expiresAt) };
					if (updated.expired !== link.expired) tx.put(links, { ...row, link: updated });
					const key = { thing, task: request.task };
					const event =
						request.op === "stop"
							? request
							: {
									...request,
									digest: requestDigest(request),
									idHeldElsewhere: await idUsedElsewhere(
										tx,
										key,
										request.op === "start" ? request.task : request.input,
									),
								};
					return (await apply(tx, key, row, updated, event, now, access)).answer ?? null;
				}, ctx),
			taskEvent: (
				{ event, generation, ...key }: TaskAddress & { event: LocalEvent; generation?: number },
				ctx: Ctx,
			) =>
				mark.write(async (tx) => {
					const row = await tx.get(links, { thing: key.thing });
					if (row?.link === undefined) return false;
					const reduced =
						event.op === "handed-on"
							? { ...event, tasks: Object.fromEntries(event.tasks.map(({ id, outcome }) => [id, outcome])) }
							: event;
					return (await apply(tx, key, row, row.link, reduced, Date.now(), "allowed", generation)).changed;
				}, ctx),
			receivedTaskOf: ({ session }: { session: SessionId }, ctx: Ctx) =>
				mark.read(async (tx) => (await receivedTaskOf(tx, session)) ?? null, ctx),
			laneRow: (key: TaskAddress, ctx: Ctx) =>
				mark.read(async (tx): Promise<Static<typeof LaneRow> | null> => {
					const row = await tx.get(links, { thing: key.thing });
					const task = await tx.get(tasks, key);
					if (row?.link === undefined || task === undefined) return null;
					const accepted: Static<typeof HeldInput>[] = [];
					for await (const input of readInputs(tx, key)) {
						if (input.input !== undefined) accepted.push(input.input);
					}
					return {
						metadata: task.metadata,
						inputs: accepted,
						place: row.place,
						person: row.link.person,
						link: row.link.id,
						ended: row.link.ended !== undefined,
						delivery: task.delivery,
					};
				}, ctx),
			laneIndex: (ctx: Ctx) =>
				mark.read(async (tx) => {
					const places = new Map<ThingId, WorkspaceId>();
					const making: { place: WorkspaceId; task: string }[] = [];
					const sessions: string[] = [];
					const work: TaskAddress[] = [];
					for await (const row of tx.rows(links, query(linkTable))) places.set(row.thing, row.place);
					for await (const { thing, task, metadata } of tx.rows(tasks, query(Tasks))) {
						if (metadata.kind !== "task") continue;
						if (metadata.session.phase === "made") sessions.push(metadata.session.id);
						const place = places.get(thing);
						if (metadata.session.phase === "making" && place !== undefined) making.push({ place, task });
						// nextWork only needs the task's terminal and cleanup flags to decide whether to start a lane.
						if (nextWork({ ...metadata, inputs: [], refusedInputs: {} }).kind !== "nothing")
							work.push({ thing, task });
					}
					return { making, sessions, tasks: work };
				}, ctx),
			reportPage: async (
				{ thing, id, after }: { thing: IncomingRow["thing"]; id: string; after?: Static<typeof ReportCursor> },
				ctx: Ctx,
			) => {
				const result = await mark.write(async (tx): Promise<Static<typeof ReportPage> | null> => {
					const row = await tx.get(links, { thing });
					const link = row?.link;
					if (row === undefined || link?.id !== id) return null;
					const terms = termsOf(row, link);
					if (link.ended !== undefined) {
						return { state: link.ended === "gone-back" ? "gone_back" : "revoked", terms, reports: [] };
					}
					if (after !== undefined && (await tx.get(reports, { thing, number: after.number }))?.id !== after.id) {
						const ended = await endLink(tx, thing, "gone-back");
						if (ended?.link === undefined) throw new Error("An ended link has no record");
						tx.put(links, {
							...ended,
							link: { ...ended.link, callerTold: true, firstToldAt: ended.link.firstToldAt ?? Date.now() },
						});
						return { state: "gone_back", terms, reports: [] };
					}
					const page: Report[] = [];
					const number = after?.number ?? 0;
					let bytes = 2;
					for await (const { report } of tx.rows(
						reports,
						query(Reports)
							.where((row) => and(eq(row.thing, thing), gt(row.number, number)))
							.orderBy((row) => row.number, "asc"),
					)) {
						bytes += Buffer.byteLength(JSON.stringify(report)) + Number(page.length > 0);
						if (bytes > PAGE_MAX_BYTES) {
							if (page.length === 0) throw new Error("An incoming report is larger than a page");
							break;
						}
						page.push(report);
					}
					return { state: "active", terms, reports: page };
				}, ctx);
				if (result !== null && result.state !== "active") linkEnded(thing);
				return result;
			},
			take: ({ input, delivery, ...key }: Static<typeof DeliveryKey>, ctx: Ctx) =>
				mark.write(async (tx) => {
					const row = await tx.get(tasks, key);
					if (row?.metadata.kind !== "task" || row.metadata.ending !== undefined) return false;
					if (row.delivery.held.some((hold) => hold.delivery === delivery && hold.input === input)) return true;
					for await (const entry of readInputs(tx, key)) {
						if (entry.id !== input || entry.input?.phase !== "placed") continue;
						tx.put(tasks, {
							...row,
							delivery: {
								generation: row.delivery.generation + 1,
								held: [...row.delivery.held, { delivery, input }],
							},
						});
						return true;
					}
					return false;
				}, ctx),
			releaseDelivery: ({ input, delivery, ...key }: Static<typeof DeliveryKey>, ctx: Ctx) =>
				mark.write(async (tx) => {
					const row = await tx.get(tasks, key);
					const matches = (hold: { delivery: string; input: string }) =>
						hold.delivery === delivery && hold.input === input;
					if (row?.delivery.held.some(matches)) {
						tx.put(tasks, {
							...row,
							delivery: { ...row.delivery, held: row.delivery.held.filter((hold) => !matches(hold)) },
						});
					}
					return null;
				}, ctx),
			firstTaskAt: (ctx: Ctx) =>
				mark.read(async (tx) => (await tx.get(history, FIRST_TASK))?.firstTaskAt ?? null, ctx),
		},
	};
}

function requestDigest(request: Exclude<Static<typeof TaskRequestSchema>, { op: "stop" }>): string {
	const content =
		request.op === "start"
			? [request.op, request.task, request.crossed, request.asker, request.name, request.text]
			: [request.op, request.task, request.input, request.text];
	return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}
