import {
	add,
	and,
	bool,
	eq,
	evolveTable,
	gt,
	int,
	json,
	lit,
	nul,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	query,
	SessionId,
	type Static,
	type StoreSelf,
	str,
	ThingId,
	type Tx,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { compile } from "@earendil-works/pi-schema";
import {
	Id,
	Name,
	type OutgoingTask,
	TASK_PAGE_SIZE,
	type TaskDetails,
	type TaskDetailsRequest,
	type TaskInput,
	Text,
	Time,
} from "../contract.ts";
import { type CallerTask, inputNoticeId, type LinkEnd, type Notice, step, taskNoticeId } from "../core/caller-task.ts";
import { RECORDED, type Report, ReportSchema, TaskRequestSchema } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import { TaskKeyFields } from "../receiver/task-records.ts";

const Start = obj({ op: lit("start"), task: Id, crossed: int(), asker: Name, name: opt(Name), text: Text });
const FollowUp = obj({ op: lit("input"), task: Id, input: Id, text: Text });
export const TaskRequest = TaskRequestSchema;
export type TaskRequest = Static<typeof TaskRequest>;

const cursor = { number: int(), id: Id };
export const ReportCursor = obj(cursor);
export const ReportRequest = obj({ op: lit("reports"), after: opt(ReportCursor), wait: int() });
export type ReportRequest = Static<typeof ReportRequest>;

const permanentCodes = oneOf(...RECORDED, "full", "conflict", "unknown_task", "revoked", "gone_back");
const refusal = obj({ kind: lit("refused"), code: permanentCodes, text: opt(str()) });
const failure = oneOf("no-session", "no-model", "error", "unclear");
const linkEnd = oneOf("closed", "revoked", "given-up", "restored", "gone-back");
const ended = { kind: lit("ended"), ...cursor, task: Id, at: Time, input: Id };
const inputOutcome = union([
	obj({
		kind: lit("answered"),
		report: union([obj({ ...ended, answer: str(), cut: bool() }), obj({ ...ended, silent: lit(true) })]),
	}),
	refusal,
	obj({ kind: lit("cut-short"), reason: opt(failure) }),
	obj({ kind: oneOf("dropped", "lost") }),
]);
const inputs = {
	id: Id,
	asker: str(),
	request: union([Start, FollowUp]),
} as const;
const Input = union([
	obj({ ...inputs, phase: oneOf("waiting", "accepted") }),
	obj({ ...inputs, phase: lit("ended"), outcome: inputOutcome }),
]);
const stop = { id: Id, asker: str() };
const task = {
	id: Id,
	asker: str(),
	confirmed: bool(),
	startSent: bool(),
	stop: opt(
		union([
			obj({ ...stop, phase: oneOf("waiting", "recorded", "settled") }),
			obj({
				...stop,
				phase: lit("refused"),
				refusal: union([
					obj({ code: permanentCodes, forNow: lit(false), text: str() }),
					obj({ code: oneOf("busy", "unavailable", "waiting"), forNow: lit(true), text: str() }),
				]),
			}),
		]),
	),
	handedOn: opt(union([obj({ pending: int(), at: Time }), obj({ left: int(), at: Time })])),
	linkEnd: opt(linkEnd),
} as const;
const failed = { state: lit("failed"), reason: failure };
const stopped = { state: lit("stopped"), by: oneOf("caller", "receiver") };
const refused = { state: lit("refused"), refusal };
const lost = { state: lit("lost"), reason: linkEnd };
const header = union([
	obj({ ...task, state: oneOf("waiting", "running", "answered", "stopping") }),
	obj({ ...task, ...failed }),
	obj({ ...task, ...stopped }),
	obj({ ...task, ...refused }),
	obj({ ...task, ...lost }),
]);

const noticeKey = { thing: ThingId, id: str() };
export const NoticeKey = obj(noticeKey);
const noticeFields = { id: str(), task: Id, asker: str() };
const NoticeRecord = union([
	obj({ ...noticeFields, kind: lit("input"), input: Id, outcome: inputOutcome }),
	obj({ ...noticeFields, kind: lit("task"), end: union([obj(failed), obj(stopped), obj(refused), obj(lost)]) }),
]);
const readNotice = compile(NoticeRecord).check;

export const DeliveryAttempt = obj({
	session: SessionId,
	conversation: ConversationKey,
	hold: opt(obj({ ...TaskKeyFields, input: str(), delivery: str() })),
});
export const DeliveryResult = oneOf(
	"sent",
	"person",
	"no-access",
	"at-rest",
	"blocked",
	"removed",
	"archived",
	"unknown",
);
export const NoticeDelivery = oneOf("pending", "delivered", "possibly-undelivered");

export function noticeDelivery(result: Static<typeof DeliveryResult> | undefined): Static<typeof NoticeDelivery> {
	switch (result) {
		case undefined:
			return "pending";
		case "removed":
		case "archived":
		case "unknown":
			return "possibly-undelivered";
		default:
			return "delivered";
	}
}
export const PendingNotice = union([
	obj({
		...noticeKey,
		notice: NoticeRecord,
		name: opt(Name),
		attempt: opt(DeliveryAttempt),
		result: opt(DeliveryResult),
	}),
	nul(),
]);
export const NoticeProgress = obj({
	...noticeKey,
	attempt: opt(DeliveryAttempt),
	result: opt(DeliveryResult),
	complete: bool(),
});

const TasksV1 = peersPlugin.table("outgoing-tasks", {
	version: 1,
	columns: {
		thing: ThingId,
		task: str(),
		askedAt: int(),
		endedAt: opt(int()),
		attempts: int(),
		record: json(header, { version: 1 }),
	},
	key: ["thing", "task"],
});
export const Tasks = evolveTable(TasksV1, (edit) =>
	edit.add("revision", int({ default: 0 })).index("by_asked", ["thing", "askedAt"]),
);

/** Uses by_asked, including the task key to break timestamp ties. */
export const newestOutgoingTasks = ({ thing }: { thing: ThingId }) =>
	query(Tasks)
		.where((row) => eq(row.thing, thing))
		.orderBy((row) => row.askedAt, "desc");

const InputsV1 = peersPlugin.table("outgoing-inputs", {
	version: 1,
	columns: { thing: ThingId, task: str(), position: int(), record: json(Input, { version: 1 }) },
	key: ["thing", "task", "position"],
});
const Inputs = evolveTable(InputsV1, (edit) =>
	edit
		.add("answered", bool({ default: false }))
		.rows(({ record }) => ({ answered: record.phase === "ended" && record.outcome.kind === "answered" }))
		.index("by_answered", ["thing", "task", "answered"]),
);
const Reports = peersPlugin.table("outgoing-reports", {
	version: 1,
	columns: { thing: ThingId, number: int(), id: str(), delivered: bool(), record: json(ReportSchema, { version: 1 }) },
	key: ["thing", "number"],
});
const NoticesV1 = peersPlugin.table("outgoing-notices", {
	version: 1,
	columns: { thing: ThingId, id: str(), delivered: bool(), record: json(unknown(), { version: 1 }) },
	key: ["thing", "id"],
});

const NoticesV2 = evolveTable(NoticesV1, (edit) =>
	edit
		.add("attempt", opt(json(DeliveryAttempt, { version: 1 })))
		.add("result", opt(json(DeliveryResult, { version: 1 })))
		.index("pending", ["delivered", "thing", "id"]),
);

// Version two notices have no queue position. The first delivery orders the pending ones from the stored reports.
const UNORDERED_NOTICE = 0;

/** W25 reads the recorded result alongside the task's input or terminal outcome. */
export const Notices = evolveTable(NoticesV2, (edit) =>
	edit
		.add("position", int({ default: UNORDERED_NOTICE }))
		.dropIndex("pending")
		.index("pending", ["delivered", "position"]),
);

const NoticeQueue = peersPlugin.table("outgoing-notice-queue", {
	version: 1,
	columns: { id: str(), last: int() },
	key: ["id"],
});
const NOTICE_QUEUE = { id: "delivery" };

type TaskRow = { thing: ThingId; task: string; askedAt: number; endedAt?: number; attempts: number; revision?: number };

const isSession = compile(SessionId).check;

export function viewTask({
	task,
	askedAt,
	endedAt,
	revision,
	record,
}: TaskRow & {
	record: Static<typeof header>;
	revision: number;
}): OutgoingTask {
	const session = record.asker.startsWith("session:") ? record.asker.slice("session:".length) : undefined;
	return {
		task,
		askedAt,
		revision,
		asker: record.asker,
		...(isSession(session) ? { askerSession: session } : {}),
		state: record.state,
		...(endedAt === undefined ? {} : { endedAt }),
		...(record.handedOn === undefined ? {} : { handedOn: record.handedOn }),
		...(record.state === "failed" ? { failure: record.reason } : {}),
		...(record.state === "stopped" ? { stoppedBy: record.by } : {}),
		...(record.state === "refused" ? { refusal: record.refusal.text ?? record.refusal.code } : {}),
	};
}

function shownInput(input: CallerTask["inputs"][number]): TaskInput {
	const {
		id,
		request: { text },
	} = input;
	if (input.phase !== "ended") return { id, text, state: input.phase };
	const outcome = input.outcome;
	if (outcome.kind === "answered") {
		const reply = outcome.report;
		return "answer" in reply
			? { id, text, state: "answered", answer: reply.answer, cut: reply.cut }
			: { id, text, state: "answered", silent: true };
	}
	return {
		id,
		text,
		state: outcome.kind,
		...(outcome.kind === "refused" ? { refusal: outcome.text ?? outcome.code } : {}),
	};
}

export function taskTables(self: Pick<StoreSelf<PiRoamPrincipal>, "table">) {
	const tasks = self.table(Tasks);
	const inputs = self.table(Inputs);
	const reports = self.table(Reports);
	const notices = self.table(Notices);
	const queue = self.table(NoticeQueue);
	const pending = query(Notices).where((row) => eq(row.delivered, false));

	async function possiblyUndelivered(tx: Tx, thing: ThingId, id: string): Promise<boolean> {
		const notice = await tx.get(notices, { thing, id });
		return noticeDelivery(notice?.result) === "possibly-undelivered";
	}

	async function inputForView(
		tx: Tx,
		thing: ThingId,
		task: string,
		input: CallerTask["inputs"][number],
	): Promise<TaskInput> {
		const shown = shownInput(input);
		return input.phase === "ended" && (await possiblyUndelivered(tx, thing, inputNoticeId(task, input.id)))
			? { ...shown, possiblyUndelivered: true }
			: shown;
	}

	async function load(tx: Tx, row: TaskRow & { record: Static<typeof header> }) {
		const { thing, task } = row;
		const ordered = query(Inputs)
			.where((row) => and(eq(row.thing, thing), eq(row.task, task)))
			.orderBy((row) => row.position, "asc");
		const records: CallerTask["inputs"][number][] = [];
		for await (const input of tx.rows(inputs, ordered)) records.push(input.record);
		const [first, ...rest] = records;
		if (first === undefined) throw new Error("An outgoing task has no first input.");
		const record: CallerTask = { ...row.record, inputs: [first, ...rest] };
		return { ...row, record };
	}

	async function all(tx: Tx, thing: ThingId) {
		const rows = new Map<string, Awaited<ReturnType<typeof load>>>();
		const ordered = query(Tasks).where((row) => eq(row.thing, thing));
		for await (const row of tx.rows(tasks, ordered)) rows.set(row.task, await load(tx, row));
		return rows;
	}

	function save(tx: Tx, row: TaskRow, task: CallerTask, now: number, previous?: CallerTask): void {
		const { inputs: ordered, ...record } = task;
		ordered.forEach((input, position) => {
			if (input !== previous?.inputs[position]) {
				tx.put(inputs, {
					thing: row.thing,
					task: row.task,
					position,
					record: input,
					answered: input.phase === "ended" && input.outcome.kind === "answered",
				});
			}
		});
		const endedAt =
			task.state === "failed" || task.state === "lost" || task.state === "stopped" || task.state === "refused"
				? (row.endedAt ?? now)
				: undefined;
		tx.put(tasks, { ...row, endedAt, record, revision: (row.revision ?? 0) + 1 });
	}

	async function tell(tx: Tx, thing: ThingId, entries: readonly Notice[]): Promise<void> {
		if (entries.length === 0) return;
		let position = (await tx.get(queue, NOTICE_QUEUE))?.last ?? 0;
		// The report fold supplies notices in report order, with each report's outcomes in input order.
		for (const notice of entries) {
			tx.put(notices, {
				thing,
				id: notice.id,
				delivered: false,
				position: ++position,
				record: notice,
				attempt: undefined,
				result: undefined,
			});
		}
		tx.put(queue, { ...NOTICE_QUEUE, last: position });
	}

	async function orderOldNotices(tx: Tx) {
		const old = [];
		for await (const row of tx.rows(
			notices,
			pending.where((row) => eq(row.position, UNORDERED_NOTICE)),
		))
			old.push(row);
		const ordered = [];
		for (const [thing, rows] of Map.groupBy(old, ({ thing }) => thing)) {
			const ends = new Map<string, number>();
			for await (const { record } of tx.rows(
				reports,
				query(Reports).where((row) => eq(row.thing, thing)),
			)) {
				if (record.kind === "stopped" || record.kind === "failed") ends.set(record.task, record.number);
			}
			const positions = new Map<string, number>();
			for await (const row of tx.rows(
				inputs,
				query(Inputs).where((row) => eq(row.thing, thing)),
			)) {
				positions.set(inputNoticeId(row.task, row.record.id), row.position);
			}
			const ranked = rows.map((row) => {
				const { record } = row;
				if (!readNotice(record)) throw new Error("Invalid outgoing task notice");
				let number: number | undefined;
				if (record.kind === "task" || record.outcome.kind === "cut-short" || record.outcome.kind === "dropped") {
					number = ends.get(record.task);
				} else if (record.outcome.kind === "answered") {
					number = record.outcome.report.number;
				}
				return { row, number, inputPosition: positions.get(row.id) };
			});
			// Unnumbered outcomes have no recoverable report order. Within a terminal report the task notice follows its inputs.
			ranked.sort((a, b) => {
				if (a.number !== b.number) {
					if (a.number === undefined) return 1;
					if (b.number === undefined) return -1;
					return a.number - b.number;
				}
				if (a.inputPosition === undefined) return b.inputPosition === undefined ? 0 : 1;
				return b.inputPosition === undefined ? -1 : a.inputPosition - b.inputPosition;
			});
			ordered.push(...ranked.map(({ row }) => row));
		}
		// Existing notices precede positions allocated after the upgrade. Keep their receipts and delivery attempts.
		ordered.forEach(({ thing, id }, index) => {
			tx.update(notices, { thing, id }, { position: index - ordered.length });
		});
		return ordered[0];
	}

	async function endTasks(
		tx: Tx,
		thing: ThingId,
		reason: LinkEnd,
		now: number,
		applied?: ReadonlyMap<string, CallerTask>,
	): Promise<void> {
		for (const row of (await all(tx, thing)).values()) {
			const task = applied?.get(row.task) ?? row.record;
			const change = step(task, { kind: "link-ended", reason }, now);
			save(tx, row, change.task, now, row.record);
			await tell(tx, thing, change.tell);
		}
	}

	function forget(tx: Tx, thing: ThingId): void {
		tx.deleteWhere(tasks, (row) => eq(row.thing, thing));
		tx.deleteWhere(inputs, (row) => eq(row.thing, thing));
		tx.deleteWhere(reports, (row) => eq(row.thing, thing));
		tx.deleteWhere(notices, (row) => eq(row.thing, thing));
	}

	return {
		tasks,
		all,
		read: async (tx: Tx, thing: ThingId, task: string) => {
			const row = await tx.get(tasks, { thing, task });
			return row === undefined ? undefined : load(tx, row);
		},
		details: async (tx: Tx, thing: ThingId, { task, after = 0 }: TaskDetailsRequest): Promise<TaskDetails | null> => {
			const first = (await tx.get(inputs, { thing, task, position: 0 }))?.record;
			if (first === undefined) return null;
			if (first.request.op !== "start") throw new Error("An outgoing task has no start.");
			const records = query(Inputs).where((row) => and(eq(row.thing, thing), eq(row.task, task)));
			const answer = records.where((row) => eq(row.answered, true)).orderBy((row) => row.position, "desc");
			const newest = (await tx.page(inputs, answer, 1)).items[0]?.record;
			const followUpQuery = records.where((row) => gt(row.position, Math.max(0, after)));
			const { items, next } = await tx.page(inputs, followUpQuery, TASK_PAGE_SIZE);
			const last = items.at(-1);
			const firstInput = await inputForView(tx, thing, task, first);
			const followUps = await Promise.all(items.map(({ record }) => inputForView(tx, thing, task, record)));
			const lastAnswer =
				newest?.id === first.id
					? firstInput
					: newest === undefined
						? undefined
						: await inputForView(tx, thing, task, newest);
			const uncertain = await possiblyUndelivered(tx, thing, taskNoticeId(task));
			return {
				first: firstInput,
				...(uncertain ? { possiblyUndelivered: true } : {}),
				askedBy: first.request.asker,
				followUps,
				...(first.request.name === undefined ? {} : { name: first.request.name }),
				...(lastAnswer === undefined ? {} : { lastAnswer }),
				...(next !== undefined && last !== undefined ? { moreAfter: last.position } : {}),
			};
		},
		save,
		tell,
		nextNotice: async (tx: Tx): Promise<{ notice: Static<typeof PendingNotice>; reordered: boolean }> => {
			const [head] = (
				await tx.page(
					notices,
					pending.orderBy((row) => row.position, "asc"),
					1,
				)
			).items;
			const reordered = head?.position === UNORDERED_NOTICE;
			const row = reordered ? await orderOldNotices(tx) : head;
			if (row === undefined) return { notice: null, reordered };
			const { thing, id, record, attempt, result } = row;
			if (!readNotice(record)) throw new Error("Invalid outgoing task notice");
			const first = await tx.get(inputs, { thing, task: record.task, position: 0 });
			if (first?.record.request.op !== "start") throw new Error("An outgoing notice has no task start");
			const { name } = first.record.request;
			return {
				reordered,
				notice: {
					thing,
					id,
					notice: record,
					...(name === undefined ? {} : { name }),
					...(attempt === undefined ? {} : { attempt }),
					...(result === undefined ? {} : { result }),
				},
			};
		},
		noticeResult: async (tx: Tx, key: Static<typeof NoticeKey>) => (await tx.get(notices, key))?.result ?? null,
		markNotice: async (tx: Tx, { thing, id, attempt, result, complete }: Static<typeof NoticeProgress>) => {
			const row = await tx.get(notices, { thing, id });
			if (row === undefined || row.delivered) return false;
			// A concurrent restart may already have recorded the conversation to check.
			if (result === undefined && row.attempt !== undefined) return false;
			tx.put(notices, { ...row, attempt, result, delivered: complete });
			if (
				noticeDelivery(result) === "possibly-undelivered" &&
				noticeDelivery(row.result) !== "possibly-undelivered"
			) {
				if (!readNotice(row.record)) throw new Error("Invalid outgoing task notice");
				// The notice and the task view's invalidation must become visible together.
				tx.update(tasks, { thing, task: row.record.task }, (task) => ({ revision: add(task.revision, 1) }));
			}
			return true;
		},
		recordReports: (tx: Tx, thing: ThingId, page: readonly Report[]) => {
			for (const report of page) {
				tx.put(reports, { thing, number: report.number, id: report.id, delivered: false, record: report });
			}
		},
		endTasks,
		forget,
	};
}

export type TaskTables = ReturnType<typeof taskTables>;
