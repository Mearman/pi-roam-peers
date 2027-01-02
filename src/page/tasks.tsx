// Both link kinds use the same rows and expose actions through their own ticks.

import { Button, Stack } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type ThingViewProps,
	useAction,
	useLinks,
	useMessages,
	useTargetNames,
} from "@earendil-works/pi-roam/v1/web";
import { memo, useEffect, useState } from "react";
import type {
	IncomingKind,
	IncomingTask,
	OutgoingKind,
	OutgoingTask,
	TaskDetails,
	TaskDetailsRequest,
	TaskInput,
} from "../contract.ts";
import { INCOMING_TASK_KEYS, messages, OUTGOING_TASK_KEYS } from "../messages.ts";
import { peersPlugin } from "../plugin.ts";
import { type SendInput, type StartTask, TaskForm } from "./hand-over.tsx";

export const TasksView = peersPlugin.view("tasks");
export const TASKS_READ = ["tasks"] as const;

type Task = IncomingTask | OutgoingTask;
type StopTask = (args: { task: string }, ctx: Context) => Promise<unknown>;
type ReadDetails = (args: TaskDetailsRequest, ctx: Context) => Promise<TaskDetails | null>;

type ListProps = {
	rows: readonly Task[];
	readDetails: ReadDetails;
	moreTasks: ((ctx: Context) => Promise<unknown>) | undefined;
	sessionLink?: (row: Task) => string | undefined;
	askerName?: (row: Task) => string | undefined;
	start?: StartTask;
	send?: SendInput;
	stop?: StopTask;
};

export function IncomingTasks({ held }: ThingViewProps<typeof IncomingKind, typeof TASKS_READ>) {
	const links = useLinks();
	const { tasks } = held.data;
	const { read, manage } = held.can;
	if (read === undefined) return null;
	return (
		<TasksList
			rows={tasks.rows}
			readDetails={read.taskDetails}
			moreTasks={tasks.moreAfter ? read.moreTasks : undefined}
			sessionLink={(row) =>
				"session" in row && row.session !== undefined
					? links.href({ kind: "workspace", workspace: row.session })
					: undefined
			}
			stop={manage?.stop}
		/>
	);
}

export function OutgoingTasks({ held }: ThingViewProps<typeof OutgoingKind, typeof TASKS_READ>) {
	const { tasks } = held.data;
	const { workspaces } = useTargetNames({
		workspaces: tasks.rows.flatMap((row) => (row.askerSession === undefined ? [] : [row.askerSession])),
	});
	const { read, use, manage } = held.can;
	if (read === undefined) return null;
	return (
		<TasksList
			rows={tasks.rows}
			readDetails={read.taskDetails}
			moreTasks={tasks.moreAfter ? read.moreTasks : undefined}
			askerName={(row) =>
				"askerSession" in row && row.askerSession !== undefined ? workspaces.get(row.askerSession)?.name : undefined
			}
			start={use?.start}
			send={use?.send}
			stop={use?.stop ?? manage?.stop}
		/>
	);
}

export function TasksList({ rows, readDetails, moreTasks, start, send, stop, sessionLink, askerName }: ListProps) {
	const { t } = useMessages(messages);
	const action = useAction();
	return (
		<Stack gap="medium">
			{start === undefined ? null : <TaskForm start={start} />}
			{rows.length === 0 ? (
				<p>{t("noTasks")}</p>
			) : (
				<ol aria-label={t("tasksView")}>
					{rows.map((row) => (
						<TaskRow
							key={row.task}
							row={row}
							sessionHref={sessionLink?.(row)}
							askerName={askerName?.(row)}
							readDetails={readDetails}
							send={send}
							stop={stop}
						/>
					))}
				</ol>
			)}
			{moreTasks === undefined ? null : (
				<Button disabled={action.pending} onClick={() => void action.run(moreTasks)}>
					{t("moreTasks")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}

const TaskRow = memo(function TaskRow({
	row,
	sessionHref,
	askerName,
	readDetails,
	send,
	stop,
}: {
	row: Task;
	sessionHref: string | undefined;
	askerName: string | undefined;
	readDetails: ReadDetails;
	send: SendInput | undefined;
	stop: StopTask | undefined;
}) {
	const { t } = useMessages(messages);
	const read = useAction();
	const stopAction = useAction();
	const [snapshot, setSnapshot] = useState<{ revision: number; details: TaskDetails | null }>();
	const details = snapshot?.details;
	const { task, revision, state, askedAt, endedAt, handedOn } = row;
	const { overlap, run } = read;
	useEffect(() => {
		let current = true;
		void overlap((ctx) => readDetails({ task }, ctx)).then((result) => {
			if (current && result.kind === "done") setSnapshot({ revision, details: result.value });
		});
		return () => {
			current = false;
		};
	}, [overlap, readDetails, task, revision]);

	const moreAfter = details?.moreAfter;
	async function more() {
		if (moreAfter === undefined) return;
		const result = await run((ctx) => readDetails({ task, after: moreAfter }, ctx));
		if (result.kind !== "done" || result.value === null) return;
		const page = result.value;
		setSnapshot((previous) =>
			previous?.revision === revision && previous.details?.moreAfter === moreAfter
				? { revision, details: { ...page, followUps: [...previous.details.followUps, ...page.followUps] } }
				: previous,
		);
	}

	const stateText = "claimedAsker" in row ? t(INCOMING_TASK_KEYS[row.state]) : t(OUTGOING_TASK_KEYS[row.state]);
	const title = details?.name ?? details?.first.text?.split(/\r?\n/, 1)[0]?.trim();
	const ended = state === "failed" || state === "stopped" || state === "refused" || state === "lost";
	const canAsk = !ended && state !== "stopping";
	return (
		<li aria-label={t("taskRow")}>
			<Stack gap="xSmall">
				<h3>{title || t("taskRow")}</h3>
				<div>
					<strong>{stateText}</strong>
				</div>
				<div>
					{"claimedAsker" in row
						? t("claimedAsker", row.claimedAsker)
						: t("taskAsker", askerName ?? details?.askedBy ?? row.asker)}
				</div>
				{askedAt === 0 ? null : <TaskTime time={askedAt} />}
				{endedAt === undefined ? null : (
					<div>
						{t("taskEnded")} <TaskTime time={endedAt} />
					</div>
				)}
				{sessionHref === undefined ? null : <a href={sessionHref}>{t("openTaskSession")}</a>}
				{row.stoppedBy === undefined ? null : (
					<div>{t(row.stoppedBy === "caller" ? "stoppedByCaller" : "stoppedByReceiver")}</div>
				)}
				{row.failure === undefined ? null : <div>{t(FAILURE_KEYS[row.failure])}</div>}
				{details?.possiblyUndelivered ? <div>{t("possiblyUndelivered")}</div> : null}
				{"refusal" in row && row.refusal !== undefined ? <p>{row.refusal}</p> : null}
				{handedOn === undefined ? null : (
					<div>
						{"pending" in handedOn ? t("handedOnPending", handedOn.pending) : t("handedOnLeft", handedOn.left)}{" "}
						<TaskTime time={handedOn.at} />
					</div>
				)}
				{details?.first.text === undefined ? null : (
					<div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{details.first.text}</div>
				)}
				{details?.first.possiblyUndelivered && details.lastAnswer?.id !== details.first.id ? (
					<div>{t("possiblyUndelivered")}</div>
				) : null}
				{details?.lastAnswer === undefined ? null : (
					<div>
						{t("lastTaskAnswer")}
						<Reply input={details.lastAnswer} />
					</div>
				)}
				{details && details.followUps.length > 0 ? (
					<details open>
						<summary>{t("followUps")}</summary>
						<ul>
							{details.followUps.map((input) => (
								<InputRow key={input.id} input={input} />
							))}
						</ul>
						{moreAfter === undefined ? null : (
							<Button disabled={read.pending} onClick={() => void more()}>
								{t("moreFollowUps")}
							</Button>
						)}
					</details>
				) : null}
				<ErrorLine text={read.error} />
				{canAsk && send !== undefined ? <TaskForm task={task} send={send} /> : null}
				{canAsk && stop !== undefined ? (
					<div>
						<Button
							disabled={stopAction.pending}
							onClick={() => void stopAction.run((ctx) => stop({ task }, ctx))}
						>
							{t("stopTask")}
						</Button>
						<ErrorLine text={stopAction.error} />
					</div>
				) : null}
			</Stack>
		</li>
	);
});

const FAILURE_KEYS = {
	"no-session": "taskNoSession",
	"no-model": "taskNoModel",
	error: "taskError",
	unclear: "taskUnclear",
} as const;

const INPUT_KEYS = {
	waiting: "taskWaiting",
	accepted: "taskAccepted",
	answered: "taskAnswered",
	refused: "taskRefused",
	"cut-short": "inputCutShort",
	dropped: "inputDropped",
	lost: "taskLost",
} as const satisfies Record<TaskInput["state"], string>;

function TaskTime({ time }: { time: number }) {
	const date = new Date(time);
	return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>;
}

function Reply({ input }: { input: TaskInput }) {
	const { t } = useMessages(messages);
	return (
		<div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
			{input.silent ? t("noTaskReply") : input.answer}
			{input.cut ? <div>{t("taskReplyCut")}</div> : null}
			{input.possiblyUndelivered ? <div>{t("possiblyUndelivered")}</div> : null}
		</div>
	);
}

function InputRow({ input }: { input: TaskInput }) {
	const { t } = useMessages(messages);
	return (
		<li>
			<div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{input.text}</div>
			<div>{t(INPUT_KEYS[input.state])}</div>
			{input.refusal === undefined ? null : <div>{input.refusal}</div>}
			{input.state === "answered" ? <Reply input={input} /> : null}
			{input.state !== "answered" && input.possiblyUndelivered ? <div>{t("possiblyUndelivered")}</div> : null}
		</li>
	);
}
