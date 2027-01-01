import {
	arr,
	type Ctx,
	eq,
	invalid,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	query,
	SessionId,
	type Static,
	type StoreSelf,
	ThingId,
	union,
} from "@earendil-works/pi-roam/v1";
import { Tasks, type TaskTables } from "../caller/tasks.ts";
import { Id } from "../contract.ts";
import type { CallerTask } from "../core/caller-task.ts";
import { ANSWER_PREVIEW_LENGTH, TASK_CARD_LIMIT, TaskCards } from "./cards.ts";

const OfSession = obj({ links: arr(ThingId), session: SessionId });
const FindTask = obj({ links: arr(ThingId), task: Id });

export const toolTaskMethods = {
	toolTasks: method(OfSession, TaskCards),
	toolTaskLink: method(FindTask, union([ThingId, nul()])),
};

/** Reads task headers within the authorised links and loads answer previews only for the selected cards. */
export function toolTaskReads(self: Pick<StoreSelf<PiRoamPrincipal>, "tx">, tables: TaskTables) {
	return {
		toolTasks: ({ links, session }: Static<typeof OfSession>, ctx: Ctx<PiRoamPrincipal>) =>
			self.tx(async (tx) => {
				const own = [];
				for (const thing of links) {
					const byLink = query(Tasks).where((row) => eq(row.thing, thing));
					for await (const row of tx.rows(tables.tasks, byLink)) {
						if (row.record.asker === `session:${session}`) own.push(row);
					}
				}
				const newest = own.sort((a, b) => b.askedAt - a.askedAt || a.task.localeCompare(b.task));
				const cards: Static<typeof TaskCards> = [];
				for (const { thing, task, record } of newest.slice(0, TASK_CARD_LIMIT)) {
					const row = await tables.read(tx, thing, task);
					if (row === undefined) throw new Error("The task disappeared within the read transaction.");
					const answer = lastAnswer(row.record);
					cards.push({
						link: thing,
						task,
						state: record.state,
						...(answer === undefined
							? {}
							: {
									lastAnswer: {
										source: "another server",
										text: Array.from(answer).slice(0, ANSWER_PREVIEW_LENGTH).join(""),
									},
								}),
					});
				}
				return cards;
			}, ctx),
		toolTaskLink: ({ links, task }: Static<typeof FindTask>, ctx: Ctx<PiRoamPrincipal>) =>
			self.tx(async (tx) => {
				let found: ThingId | null = null;
				for (const thing of links) {
					if ((await tx.get(tables.tasks, { thing, task })) === undefined) continue;
					if (found !== null) throw invalid("args", "More than one visible link has this task id.");
					found = thing;
				}
				return found;
			}, ctx),
	};
}

/** Uses report order, which is the order in which the receiver produced the answers. */
function lastAnswer(task: CallerTask): string | undefined {
	let latest: { number: number; answer: string } | undefined;
	for (const input of task.inputs) {
		if (input.phase !== "ended" || input.outcome.kind !== "answered") continue;
		const report = input.outcome.report;
		if ("answer" in report && (latest === undefined || report.number > latest.number)) latest = report;
	}
	return latest?.answer;
}
