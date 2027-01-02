import {
	type ChildRow,
	type Context,
	type Ctx,
	type EpochMs,
	type Host,
	NO_TIME,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	type SessionId,
	sessionOf,
	sleep,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type EntryRecord,
	type InboxState,
	type LiveState,
	makeWorkspace,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	SessionControl,
	SessionStart,
	SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { compile } from "@earendil-works/pi-schema";
import { markedBlock } from "../blocks.ts";
import { MAX_NAME_LENGTH } from "../core/limits.ts";
import { peersPlugin } from "../plugin.ts";

const STRAY_SUFFIX = / \[handed-over: ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\]$/;
// Pi's Things.makeWorkspace and Workspace.setName both cap names at this length.
const WORKSPACE_NAME_LIMIT = 200;
const HANDED_OVER = peersPlugin.entry<{ link: string; task: string; input: string }>("handed-over");
const isSummary = compile(SessionSummary.schema).check;
const ANSWER_ENTRIES = 100;
// The lane supplies a count of onward work, which has no Pi watch to wake this call when it changes.
const OPEN_WORK_INTERVAL_MS = 100;

type ServerContext = Ctx<PiRoamPrincipal>;
type Target = { session: SessionId; conversation: ConversationKey };
type CreationCandidate = { place: WorkspaceId; session: SessionId; task: string };
type Takeover = { kind: "taken-over"; reason: "written" | "stopped" | "archived" | "removed" };
type SessionWork = (session: SessionId, ctx: Context) => number | Promise<number>;
type Helpers = (session: SessionId, ctx: Context) => readonly SessionId[] | Promise<readonly SessionId[]>;
type Transcript = NonNullable<ReturnType<typeof sessionTranscript>>;
type Writing = { upTo: number; written: boolean; helpers: ReadonlySet<SessionId> };

/** The input's outcome in the lane. Pi's diagnostic text stays in its own server log. */
export type RestLook = "after-first-look" | "after-session-look";

export type SessionOutcome =
	| { kind: "answer"; text: string }
	| { kind: "no-reply" }
	| Takeover
	| { kind: "error"; reason: "no-model" | "error" };

/** The lane's session operations using server holds. `open` counts onward work and `helpers` resolves transitive helpers. */
export function taskSessions(
	host: Host<PiRoamPrincipal>,
	open: SessionWork,
	context: Context,
	helpers: Helpers = () => [],
) {
	const stoppedHere = new Set<SessionId>();
	const writing = new Map<SessionId, { conversation: ConversationKey; progress: Writing }>();

	function position({ session, conversation }: Target): Writing {
		const previous = writing.get(session);
		if (previous?.conversation === conversation) return previous.progress;
		const progress: Writing = { upTo: 0, written: false, helpers: new Set() };
		writing.set(session, { conversation, progress });
		return progress;
	}

	async function stopHelpers(sessions: readonly SessionId[], ctx: ServerContext): Promise<void> {
		for (const session of sessions) {
			if ((await gone(session, ctx)) !== undefined) continue;
			await stopOne({ session, conversation: await mainOf(session, ctx) }, ctx);
		}
	}

	return {
		/** Releases the transcript position when the lane releases its worker. */
		forget: (session: SessionId): void => {
			writing.delete(session);
		},

		/** Makes a shared session with the place's defaults and a temporary recovery suffix. */
		make: (args: {
			place: WorkspaceId;
			person: PersonId;
			name: string;
			task: string;
			taskName?: string;
		}): Promise<SessionId> =>
			host.root(async (ctx) => {
				const { place, person, name, task, taskName } = args;
				const things = await ctx.get(Things, {});
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: place,
						name: recoveredName(name, task, taskName),
						input: { shared: true },
						by: { kind: "person", person },
					},
					ctx,
				);
				return sessionOf(made.workspace);
			}, context),

		/** Removes the recovery suffix after the lane has recorded the session. */
		named: (session: SessionId, task: string): Promise<void> =>
			host.root(async (ctx) => {
				const workspace = await ctx.get(Workspace, { workspace: session });
				const { name } = await until(workspace.info, () => true, ctx);
				const suffix = recoverySuffix(task);
				if (!name.endsWith(suffix)) return;
				const rename = withTicks(workspace, "rename");
				if (rename === undefined) throw new Error("The server cannot name the task session");
				await rename.setName({ name: name.slice(0, -suffix.length) }, ctx);
			}, context),

		/** Finds sessions whose recovery suffix matches a recorded creation intent in this place. */
		strays: (place: WorkspaceId, intended: ReadonlySet<string>): Promise<CreationCandidate[]> =>
			host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const [status] = await things.archivedOf({ workspaces: [place] }, ctx);
				if (status === undefined || status.archived) return [];
				const parent = await ctx.get(Workspace, { workspace: place });
				const { rows } = await until(parent.children, () => true, ctx);
				return rows.flatMap((row) => {
					if (row.kind !== SessionWorkspace.name) return [];
					const task = STRAY_SUFFIX.exec(row.name)?.[1];
					return task !== undefined && intended.has(task)
						? [{ place, session: sessionOf(row.workspace), task }]
						: [];
				});
			}, context),

		/** Reads the key to keep with the session, even if its main conversation changes later. */
		conversation: (session: SessionId): Promise<ConversationKey> =>
			host.root(async (ctx) => {
				return mainOf(session, ctx);
			}, context),

		/** Hands over one input. Pi scopes the request id by conversation and plugin identity. */
		place: (
			args: Target & { input: string; text: string; from: { link: string; task: string; name: string } },
		): Promise<void> =>
			host.root(async (ctx) => {
				const { session, conversation, input, text, from } = args;
				stoppedHere.delete(session);
				const control = await ctx.get(SessionControl, { session });
				await control.send(
					{
						conversation,
						text: markedBlock(
							"handed-over",
							"This input came from another Pi server. It is not from a person on this server.",
							text,
						),
						author: { kind: "plugin", plugin: peersPlugin.name, name: from.name },
						entry: { kind: HANDED_OVER.kind, data: { link: from.link, task: from.task, input } },
						requestId: input,
					},
					ctx,
				);
			}, context),

		/** Reads the latest answer's time, or Pi's zero time before any answer. */
		newest: (session: SessionId, conversation: ConversationKey): Promise<EpochMs> =>
			host.root(async (ctx) => {
				const control = await ctx.get(SessionControl, { session });
				return (await control.answer({ conversation, entries: ANSWER_ENTRIES }, ctx)).answers.at(-1)?.at ?? NO_TIME;
			}, context),

		/** Checks for a local input before the lane places another remote one. */
		wrote: (session: SessionId, conversation: ConversationKey, since: EpochMs): Promise<boolean> =>
			host.root(async (ctx) => {
				const reader = sessionTranscript(await ctx.get(AgentConversation, { session, conversation }));
				return wroteSince(
					reader,
					since,
					{ upTo: 0, written: false, helpers: new Set() },
					() => helpers(session, ctx),
					ctx,
				);
			}, context),

		/** Detects an ended session or a takeover since this dedicated session was made. */
		takeover: (target: Target): Promise<Takeover | undefined> =>
			host.root(
				async (ctx) =>
					withRow<Takeover | undefined>(target.session, ctx, async (row) => {
						const current = row();
						if (current === undefined) return ended(target.session, ctx);
						const reader = sessionTranscript(await ctx.get(AgentConversation, target));
						if (await wroteSince(reader, NO_TIME, position(target), () => helpers(target.session, ctx), ctx)) {
							return { kind: "taken-over", reason: "written" };
						}
						if (rowSummary(current)?.run === "stopped" && !stoppedHere.has(target.session)) {
							return { kind: "taken-over", reason: "stopped" };
						}
						return undefined;
					}),
				context,
			),

		/** Reads whether an archived or removed session is now beyond the lane's control. */
		missing: (session: SessionId): Promise<Takeover | undefined> => host.root((ctx) => gone(session, ctx), context),

		/** Follows the place's children until the input and its onward work settle or the session is taken over. */
		rest: (
			args: Target & { since: EpochMs },
			waiting: Context,
			unchanged: () => Promise<boolean> = async () => true,
			looked?: (look: RestLook) => Promise<void>,
		): Promise<SessionOutcome | { kind: "changed" }> =>
			host.root(async (ctx) => {
				const { session, conversation, since } = args;
				return withRow<SessionOutcome | { kind: "changed" }>(session, ctx, async (row) => {
					const control = await ctx.get(SessionControl, { session });
					const reader = sessionTranscript(await ctx.get(AgentConversation, { session, conversation }));
					const things = await ctx.get(Things, {});
					const progress = position(args);
					const wrote = () => wroteSince(reader, NO_TIME, progress, () => helpers(session, ctx), ctx);
					let waitingFor: SessionId[] = [];
					async function busyHelpers(sessions: readonly SessionId[]): Promise<SessionId[]> {
						if (sessions.length === 0) return [];
						const facts = await things.factsOf({ rows: [...sessions] }, ctx);
						const busy = new Set(
							facts
								.filter(({ summary }) => summary === null || !isResting(sessionSummary(summary)))
								.map(({ row }) => row),
						);
						return sessions.filter((id) => busy.has(id));
					}
					for (;;) {
						if (!(await unchanged())) return { kind: "changed" };
						const outstanding = await open(session, ctx);
						await looked?.("after-first-look");
						const current = row();
						if (current === undefined) return ended(session, ctx);
						if (await wrote()) {
							return { kind: "taken-over", reason: "written" };
						}
						const summary = rowSummary(current);
						if (summary !== undefined && isResting(summary)) {
							// Pi can still show the old idle row after `send` commits. The worker's run and queue expose the work before its row report arrives.
							const first = await control.answer({ conversation, entries: ANSWER_ENTRIES }, ctx);
							const docs = await workerDocs(reader, ctx);
							if (first.state === "idle" && workerAtRest(docs, summary)) {
								if (await wrote()) return { kind: "taken-over", reason: "written" };
								// Pi's Stop report has no author. Only the receiver's own call is known here.
								if (summary.run === "stopped" && !stoppedHere.has(session))
									return { kind: "taken-over", reason: "stopped" };
								if (outstanding === 0) {
									waitingFor = await busyHelpers(waitingFor);
									if (waitingFor.length === 0) {
										const ownHelpers = await helpers(session, ctx);
										progress.helpers = new Set(ownHelpers);
										waitingFor = await busyHelpers(ownHelpers);
									}
								}
								if (outstanding === 0 && waitingFor.length === 0) {
									await looked?.("after-session-look");
									if (!(await unchanged())) return { kind: "changed" };
									if ((await open(session, ctx)) !== 0) continue;
									const last = await control.answer({ conversation, entries: ANSWER_ENTRIES }, ctx);
									const answer = last.answers.at(-1);
									if (
										row() === current &&
										last.state === "idle" &&
										(answer === undefined || answer.at <= summary.answeredAt)
									) {
										if (await wrote()) return { kind: "taken-over", reason: "written" };
										if (summary.run === "failed") {
											reportError("mearman.peers: task session failed", docs.live?.runFailure, ctx);
											return { kind: "error", reason: summary.reason === "no_model" ? "no-model" : "error" };
										}
										if (
											answer !== undefined &&
											answer.at > since &&
											answer.author?.kind === "plugin" &&
											answer.author.plugin === peersPlugin.name
										) {
											return { kind: "answer", text: answer.text };
										}
										return { kind: "no-reply" };
									}
								}
							}
						}
						await sleep(OPEN_WORK_INTERVAL_MS, ctx);
					}
				});
			}, waiting),

		/** Repeats Stop until the session is still at rest and no further answer has appeared. */
		stop: (target: Target): Promise<void> =>
			host.root(async (ctx) => {
				stoppedHere.add(target.session);
				await stopOne(target, ctx);
				await stopHelpers(await helpers(target.session, ctx), ctx);
			}, context),

		/** Stops already identified helpers during recovery, including those of a task that already stopped. */
		stopHelpers: (sessions: readonly SessionId[]): Promise<void> =>
			host.root((ctx) => stopHelpers(sessions, ctx), context),

		/** Removes an empty candidate still in its intended place and carrying its task's recovery suffix. */
		remove: ({ place, session, task }: CreationCandidate): Promise<void> =>
			host.root(async (ctx) => {
				const workspace = await ctx.get(Workspace, { workspace: session });
				const { name, parent } = await until(workspace.info, () => true, ctx);
				if (parent !== place || !name.endsWith(recoverySuffix(task)))
					throw new Error("The stray task session no longer matches its creation intent");
				const conversation = await mainOf(session, ctx);
				const reader = sessionTranscript(await ctx.get(AgentConversation, { session, conversation }));
				if ((await reader.entries({ limit: 1 }, ctx)).items.length > 0)
					throw new Error("Cannot remove a stray session with a transcript");
				const parentWorkspace = withTicks(await ctx.get(Workspace, { workspace: place }), "move");
				if (parentWorkspace === undefined) throw new Error("The server cannot remove the stray task session");
				await parentWorkspace.removeWorkspace({ workspace: session }, ctx);
				stoppedHere.delete(session);
			}, context),
	};
}

/** The session interface used by the receiver lane. */
export type TaskSessions = ReturnType<typeof taskSessions>;

function recoverySuffix(task: string): string {
	return ` [handed-over: ${task}]`;
}

function recoveredName(linkName: string, task: string, taskName?: string): string {
	const suffix = recoverySuffix(task);
	const origin = "From another server via ";
	const budget = WORKSPACE_NAME_LIMIT - suffix.length - origin.length;
	if (taskName === undefined) return `${origin}${clipName(linkName, budget)}${suffix}`;

	const beforeTitle = ' (caller title: "';
	const afterTitle = '")';
	const namesBudget = budget - beforeTitle.length - afterTitle.length;
	const titleBudget = namesBudget - Math.min(linkName.length, MAX_NAME_LENGTH);
	let title = "";
	for (const character of taskName) {
		const quoted = JSON.stringify(character).slice(1, -1);
		if (title.length + quoted.length > titleBudget) break;
		title += quoted;
	}
	return `${origin}${clipName(linkName, namesBudget - title.length)}${beforeTitle}${title}${afterTitle}${suffix}`;
}

function clipName(name: string, budget: number): string {
	// Slice counts UTF-16 units. Remove a trailing high surrogate if the cut fell inside a character.
	return name
		.slice(0, budget)
		.replace(/[\uD800-\uDBFF]$/u, "")
		.trimEnd();
}

async function mainOf(session: SessionId, ctx: ServerContext): Promise<ConversationKey> {
	const workspace = withTicks(await ctx.get(Workspace, { workspace: session }), "present");
	if (workspace === undefined) throw new Error("The server cannot read the task session");
	const initial = await until(workspace.activity, () => true, ctx);
	if (initial.summary !== null) return sessionSummary(initial.summary).main;
	// A cold session's row can lack a summary until its worker reports the main conversation.
	await ctx.get(SessionStart, { session });
	const { summary } = await until(workspace.activity, ({ summary }) => summary !== null, ctx);
	return sessionSummary(summary).main;
}

async function stopOne({ session, conversation }: Target, ctx: ServerContext): Promise<void> {
	await withRow(session, ctx, async (row) => {
		const control = await ctx.get(SessionControl, { session });
		const reader = sessionTranscript(await ctx.get(AgentConversation, { session, conversation }));
		let previous: EpochMs | undefined;
		for (;;) {
			const current = row();
			if (current === undefined) return ended(session, ctx);
			const summary = rowSummary(current);
			const { stopped } = await control.stop({ conversation }, ctx);
			const { answers, state } = await control.answer({ conversation, entries: ANSWER_ENTRIES }, ctx);
			const latest = answers.at(-1)?.at ?? NO_TIME;
			if (
				!stopped &&
				state === "idle" &&
				summary !== undefined &&
				isResting(summary) &&
				row() === current &&
				latest === previous
			) {
				if (workerAtRest(await workerDocs(reader, ctx), summary)) return;
			}
			previous = latest;
			await sleep(OPEN_WORK_INTERVAL_MS, ctx);
		}
	});
}

function sessionSummary(summary: unknown): SessionSummary {
	if (!isSummary(summary)) throw new Error("Pi returned an invalid session summary");
	return summary;
}

function rowSummary(row: ChildRow): SessionSummary | undefined {
	if (row.presence.kind === "inert" || row.presence.summary === null) return undefined;
	return sessionSummary(row.presence.summary);
}

function isResting(summary: SessionSummary): boolean {
	return summary.run !== "busy" && summary.busy === 0;
}

async function gone(session: SessionId, ctx: ServerContext): Promise<Takeover | undefined> {
	const things = await ctx.get(Things, {});
	const [status] = await things.archivedOf({ workspaces: [session] }, ctx);
	if (status === undefined) return { kind: "taken-over", reason: "removed" };
	if (status.archived) return { kind: "taken-over", reason: "archived" };
	return undefined;
}

async function ended(session: SessionId, ctx: ServerContext): Promise<Takeover> {
	const outcome = await gone(session, ctx);
	if (outcome === undefined) throw new Error("The task session left its place while it was live");
	return outcome;
}

async function withRow<T>(
	session: SessionId,
	ctx: ServerContext,
	run: (row: () => ChildRow | undefined) => Promise<T>,
): Promise<T | Takeover> {
	const missing = await gone(session, ctx);
	if (missing !== undefined) return missing;
	try {
		const workspace = await ctx.get(Workspace, { workspace: session });
		const { parent } = await until(workspace.info, () => true, ctx);
		if (parent === null) throw new Error("A task session has no place");
		const place = await ctx.get(Workspace, { workspace: parent });
		const watch = await place.children.watch(ctx);
		try {
			watch.start(async () => {});
			return await run(() => watch.value.rows.find((row) => row.workspace === session));
		} finally {
			await watch.stop();
		}
	} catch (error) {
		ctx.abortSignal?.throwIfAborted();
		const outcome = await gone(session, ctx);
		if (outcome !== undefined) return outcome;
		throw error;
	}
}

type TranscriptEntry = Pick<EntryRecord, "id" | "kind" | "data"> & {
	readonly model?: readonly { readonly timestamp?: number }[];
};

async function wroteSince(
	reader: Transcript,
	since: EpochMs,
	progress: Writing,
	helpers: () => readonly SessionId[] | Promise<readonly SessionId[]>,
	ctx: Context,
): Promise<boolean> {
	if (progress.written) return true;
	for (;;) {
		const page = await reader.entries(
			// Durable's inclusive minimum starts just after the last entry checked.
			{ minEntry: (progress.upTo + 1) as EntryRecord["id"], order: "ascending", limit: ANSWER_ENTRIES },
			ctx,
		);
		// AgentConversation describes these as Durable entries with their images replaced. The fields used here are unchanged.
		const entries = page.items as readonly TranscriptEntry[];
		for (const entry of entries) {
			const author = inputAuthor(entry);
			const at = entry.model?.[0]?.timestamp;
			if (at !== undefined && at >= since) {
				if (author?.kind === "agent" && !progress.helpers.has(author.session)) {
					progress.helpers = new Set(await helpers());
					progress.written = !progress.helpers.has(author.session);
				} else if (author?.kind === "person") {
					progress.written = true;
				}
			}
			progress.upTo = entry.id;
			if (progress.written) return true;
		}
		if (!page.more) return false;
		if (entries.length === 0) throw new Error("Pi returned an empty transcript page with more entries");
	}
}

function sessionTranscript(ref: Reference<typeof AgentConversation>) {
	const reader = withTicks(ref, "read");
	if (reader === undefined) throw new Error("The server cannot read the task transcript");
	return reader;
}

type WorkerDocs = { live?: LiveState; inbox?: InboxState };

async function workerDocs(reader: Transcript, ctx: Context): Promise<WorkerDocs> {
	const view = await until(reader.view, () => true, ctx);
	if (view === null) throw new Error("Pi returned no view of the task's conversation");
	// AgentConversation leaves pi.live and the queue's modes intact when it replaces images with references.
	const { docs } = view as { docs: { "pi.live"?: LiveState; "pi.inbox"?: InboxState } };
	return {
		...(docs["pi.live"] === undefined ? {} : { live: docs["pi.live"] }),
		...(docs["pi.inbox"] === undefined ? {} : { inbox: docs["pi.inbox"] }),
	};
}

function workerAtRest({ live, inbox }: WorkerDocs, summary: SessionSummary): boolean {
	if (live?.run !== undefined || inbox?.items.some(({ mode }) => mode !== "write") === true) return false;
	const failure = live?.runFailure;
	const run = failure === undefined ? "idle" : failure.reason === "aborted" ? "stopped" : "failed";
	return run === summary.run && failure?.reason === summary.reason;
}
