import {
	and,
	bool,
	eq,
	evolveTable,
	gt,
	int,
	json,
	lit,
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
import { type CallerTask, type LinkEnd, type Notice, step } from "../core/caller-task.ts";
import { RECORDED, type Report, ReportSchema, TaskRequestSchema } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";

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
const header = union([
	obj({ ...task, state: oneOf("waiting", "running", "answered", "stopping") }),
	obj({ ...task, state: lit("failed"), reason: failure }),
	obj({ ...task, state: lit("stopped"), by: oneOf("caller", "receiver") }),
	obj({ ...task, state: lit("refused"), refusal }),
	obj({ ...task, state: lit("lost"), reason: linkEnd }),
]);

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
const Notices = peersPlugin.table("outgoing-notices", {
	version: 1,
	columns: { thing: ThingId, id: str(), delivered: bool(), record: json(unknown(), { version: 1 }) },
	key: ["thing", "id"],
});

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

	function tell(tx: Tx, thing: ThingId, entries: readonly Notice[]): void {
		for (const notice of entries) {
			tx.put(notices, { thing, id: notice.id, delivered: false, record: notice });
		}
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
			tell(tx, thing, change.tell);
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
			const followUps = records.where((row) => gt(row.position, Math.max(0, after)));
			const { items, next } = await tx.page(inputs, followUps, TASK_PAGE_SIZE);
			const last = items.at(-1);
			return {
				first: shownInput(first),
				askedBy: first.request.asker,
				followUps: items.map(({ record }) => shownInput(record)),
				...(first.request.name === undefined ? {} : { name: first.request.name }),
				...(newest === undefined ? {} : { lastAnswer: shownInput(newest) }),
				...(next !== undefined && last !== undefined ? { moreAfter: last.position } : {}),
			};
		},
		save,
		tell,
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
