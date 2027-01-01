import {
	and,
	bool,
	eq,
	int,
	json,
	lit,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	query,
	type Static,
	type StoreSelf,
	str,
	ThingId,
	type Tx,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { Id, Name, type OutgoingTask, Text, Time } from "../contract.ts";
import { type CallerTask, type LinkEnd, type Notice, step } from "../core/caller-task.ts";
import type { Report } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";

const Start = obj({ op: lit("start"), task: Id, crossed: int(), asker: Name, name: opt(Name), text: Text });
const FollowUp = obj({ op: lit("input"), task: Id, input: Id, text: Text });
export const TaskRequest = union([Start, FollowUp, obj({ op: lit("stop"), task: Id })]);
export type TaskRequest = Static<typeof TaskRequest>;

const cursor = { number: int(), id: Id };
export const ReportCursor = obj(cursor);
export const ReportRequest = obj({ op: lit("reports"), after: opt(ReportCursor), wait: int() });
export type ReportRequest = Static<typeof ReportRequest>;

const permanentCodes = oneOf(
	"expired",
	"not_allowed",
	"ended",
	"too_many_links",
	"invalid",
	"full",
	"conflict",
	"unknown_task",
	"revoked",
	"gone_back",
);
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

export const Tasks = peersPlugin.table("outgoing-tasks", {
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
const Inputs = peersPlugin.table("outgoing-inputs", {
	version: 1,
	columns: { thing: ThingId, task: str(), position: int(), record: json(Input, { version: 1 }) },
	key: ["thing", "task", "position"],
});
const Reports = peersPlugin.table("outgoing-reports", {
	version: 1,
	columns: { thing: ThingId, number: int(), id: str(), delivered: bool(), record: json(unknown(), { version: 1 }) },
	key: ["thing", "number"],
});
const Notices = peersPlugin.table("outgoing-notices", {
	version: 1,
	columns: { thing: ThingId, id: str(), delivered: bool(), record: json(unknown(), { version: 1 }) },
	key: ["thing", "id"],
});

type TaskRow = { thing: ThingId; task: string; askedAt: number; endedAt?: number; attempts: number };

export function viewTask(row: TaskRow & { record: Pick<CallerTask, "asker" | "state" | "handedOn"> }): OutgoingTask {
	const {
		task,
		askedAt,
		endedAt,
		record: { asker, state, handedOn },
	} = row;
	// Pi diffs task lists as JSON, whose optional fields have to be absent.
	return {
		task,
		askedAt,
		asker,
		state,
		...(endedAt === undefined ? {} : { endedAt }),
		...(handedOn === undefined ? {} : { handedOn }),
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
				tx.put(inputs, { thing: row.thing, task: row.task, position, record: input });
			}
		});
		const endedAt =
			task.state === "failed" || task.state === "lost" || task.state === "stopped" || task.state === "refused"
				? (row.endedAt ?? now)
				: undefined;
		tx.put(tasks, { ...row, endedAt, record });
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
