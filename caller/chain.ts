import {
	arr,
	bool,
	type Ctx,
	eq,
	int,
	isChordError,
	json,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	PluginError,
	query,
	SessionId,
	type Static,
	type StoreSelf,
	sessionOf,
	str,
	ThingId,
	ThingsList,
	type Tx,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, INPUT_ENTRY, InputAuthor, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { type EntryRecord, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	AgentKind,
	SessionStart,
	SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { compile } from "@earendil-works/pi-schema";
import { type CallerTask, inputNoticeId } from "../core/caller-task.ts";
import { MAX_LINKS_CROSSED } from "../core/limits.ts";
import { peersPlugin } from "../plugin.ts";
import type { TaskTables } from "./tasks.ts";

const authorShape = compile(InputAuthor);
const summaryShape = compile(SessionSummary.schema);

const Input = obj({
	at: int(),
	kind: oneOf("agent", "person", "local", "unknown"),
	writer: opt(SessionId),
});
type Input = Static<typeof Input>;
const Position = obj({ conversation: ConversationKey, upTo: int() });
const AuthoredInput = obj({ id: int(), input: Input });
const Transcript = peersPlugin.table("chain-transcripts", {
	version: 1,
	columns: {
		session: SessionId,
		positions: json(arr(Position), { version: 1 }),
		inputs: json(arr(AuthoredInput), { version: 1 }),
	},
	key: ["session"],
});

export const TaskOrigin = obj({
	session: SessionId,
	thing: ThingId,
	task: str(),
	at: int(),
	crossed: int(),
	ended: bool(),
});
export type TaskOrigin = Static<typeof TaskOrigin>;
export const OnwardLink = obj({ thing: ThingId, onward: bool(), until: int() });
export const FirstTask = obj({ key: str(), firstTaskAt: int() });
export const FIRST_TASK = { key: "first-task" };

export type Evidence = ReadonlyMap<SessionId, { present: boolean; inputs: readonly Input[] }>;
export type Facts = {
	origin(session: SessionId): TaskOrigin | undefined;
	link(thing: ThingId): Static<typeof OnwardLink> | undefined;
	first: number | undefined;
};
type Reach = TaskOrigin | "unknown";
export const ReachedSession = obj({ session: SessionId, roots: arr(SessionId), unknown: bool() });
export type ReachedSession = Static<typeof ReachedSession>;

type Reached = ReadonlyMap<SessionId | "unknown", Reach>;
export type Permission = { crossed: number; parent?: SessionId };

/** Classifies a genuinely new ask using the receiving server's transcript and task facts. */
export function permission(evidence: Evidence, facts: Facts, session: SessionId, now: number): Permission {
	const tasks = reached(evidence, facts, session, now);
	if (tasks.size === 0) return { crossed: 1 };
	const task = tasks.values().next().value;
	if (
		tasks.size !== 1 ||
		task === undefined ||
		task === "unknown" ||
		task.ended ||
		helperRoot(evidence, facts, session, now) !== task.session ||
		!onlyFamily(evidence, facts, session, now, task.session)
	) {
		throw new PluginError("not_allowed", "A received task has reached this session.");
	}
	const link = facts.link(task.thing);
	if (link?.onward !== true || link.until <= now) {
		throw new PluginError("not_allowed", "The received task's link does not allow onward work.");
	}
	const crossed = task.crossed + 1;
	if (crossed > MAX_LINKS_CROSSED) throw new PluginError("too_many_links", "The task has crossed too many links.");
	return { crossed, parent: task.session };
}

/** Keeps the tasks known to have reached each scanned session for report delivery. */
export function observedReaches(evidence: Evidence, facts: Facts, now: number): ReachedSession[] {
	const observations: ReachedSession[] = [];
	for (const session of evidence.keys()) {
		const tasks = reached(evidence, facts, session, now);
		if (tasks.size === 0) continue;
		const roots = Array.from(tasks.values()).flatMap((task) => (task === "unknown" ? [] : [task.session]));
		observations.push({ session, roots, unknown: tasks.has("unknown") });
	}
	return observations;
}

function reached(
	evidence: Evidence,
	facts: Facts,
	session: SessionId,
	before: number,
	path: ReadonlySet<SessionId> = new Set(),
): Reached {
	const tasks = new Map<SessionId | "unknown", Reach>();
	if (path.has(session)) return tasks;
	const origin = facts.origin(session);
	if (origin !== undefined && origin.at <= before) tasks.set(session, origin);
	const transcript = evidence.get(session);
	const next = new Set(path).add(session);
	for (const input of transcript?.inputs ?? []) {
		if (input.at > before) continue;
		if (input.kind === "unknown" && facts.first !== undefined && facts.first <= input.at) {
			tasks.set("unknown", "unknown");
		}
		if (input.writer !== undefined) {
			for (const [key, task] of reached(evidence, facts, input.writer, input.at, next)) tasks.set(key, task);
		}
	}
	if (transcript?.present === false && tasks.size === 0 && facts.first !== undefined && facts.first <= before) {
		tasks.set("unknown", "unknown");
	}
	return tasks;
}

/** A helper starts with an input from the task's session or from one of its helpers. Pi exposes no session maker. */
export function helperRoot(
	evidence: Evidence,
	facts: Pick<Facts, "origin">,
	session: SessionId,
	before: number,
	path = new Set<SessionId>(),
): SessionId | undefined {
	if (path.has(session)) return undefined;
	const root = facts.origin(session);
	if (root !== undefined && root.at <= before) return root.session;
	path.add(session);
	const first = evidence.get(session)?.inputs[0];
	return first?.writer === undefined || first.at > before
		? undefined
		: helperRoot(evidence, facts, first.writer, first.at, path);
}

function onlyFamily(
	evidence: Evidence,
	facts: Pick<Facts, "origin">,
	session: SessionId,
	before: number,
	root: SessionId,
	seen: ReadonlySet<SessionId> = new Set(),
): boolean {
	if (seen.has(session)) return true;
	const path = new Set(seen).add(session);
	const transcript = evidence.get(session);
	if (transcript?.present !== true) return false;
	return transcript.inputs.every(({ kind, at, writer }) => {
		if (at > before || kind === "local") return true;
		return (
			writer !== undefined &&
			helperRoot(evidence, facts, writer, at) === root &&
			onlyFamily(evidence, facts, writer, at, root, path)
		);
	});
}

type SavedTranscript = {
	positions: Static<typeof Position>[];
	inputs: Static<typeof AuthoredInput>[];
};

async function readTranscript(session: SessionId, previous: SavedTranscript | undefined, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(Things, {});
	try {
		const [status] = await things.archivedOf({ workspaces: [session] }, ctx);
		if (status === undefined) return undefined;
		const workspace = withTicks(await ctx.get(Workspace, { workspace: session }), "present");
		if (workspace === undefined) return undefined;
		const initial = await until(workspace.activity, () => true, ctx);
		if (initial.summary === null) await ctx.get(SessionStart, { session });
		const { summary } =
			initial.summary === null
				? await until(workspace.activity, (activity) => activity.summary !== null, ctx)
				: initial;
		if (!summaryShape.check(summary)) throw new Error("Pi returned an invalid session summary.");
		const list = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const thing = (await until(list.list, () => true, ctx)).rows.find((row) => row.from === null)?.thing;
		if (thing === undefined) return undefined;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing });
		const { rows } = await until(agent.conversations, () => true, ctx);
		const positions = new Map(previous?.positions.map(({ conversation, upTo }) => [conversation, upTo]));
		const inputs = new Map(previous?.inputs.map(({ id, input }) => [id, input]));
		let changed = previous === undefined;
		// The main conversation can change. Its previous inputs still reached the session's agents.
		for (const conversation of new Set([summary.main, ...rows.map((row) => row.conversation)])) {
			const reader = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read");
			if (reader === undefined) return undefined;
			let upTo = positions.get(conversation) ?? 0;
			for (;;) {
				const page = await reader.entries({ ...afterEntry(upTo), limit: 100, order: "ascending" }, ctx);
				for (const raw of page.items) {
					const { id, input } = transcriptInput(raw);
					upTo = id;
					if (input !== undefined) inputs.set(id, input);
				}
				if (!page.more) break;
			}
			if (upTo !== positions.get(conversation)) changed = true;
			positions.set(conversation, upTo);
		}
		return {
			changed,
			saved: {
				session,
				positions: Array.from(positions, ([conversation, upTo]) => ({ conversation, upTo })),
				inputs: Array.from(inputs, ([id, input]) => ({ id, input })).sort((first, second) => first.id - second.id),
			},
		};
	} catch (error) {
		if (isChordError(error, "gone") || isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}

function transcriptInput(raw: unknown): { id: number; input?: Input } {
	if (
		typeof raw !== "object" ||
		raw === null ||
		!("kind" in raw) ||
		typeof raw.kind !== "string" ||
		!("id" in raw) ||
		typeof raw.id !== "number"
	) {
		throw new Error("Pi returned an invalid transcript entry.");
	}
	const first: unknown = "model" in raw && Array.isArray(raw.model) ? raw.model[0] : undefined;
	const model = typeof first === "object" && first !== null ? first : undefined;
	const at =
		model !== undefined && "timestamp" in model && typeof model.timestamp === "number" ? model.timestamp : undefined;
	const data = "data" in raw ? raw.data : undefined;
	const author = typeof data === "object" && data !== null ? inputAuthor({ kind: raw.kind, data }) : undefined;
	if (at !== undefined && authorShape.check(author)) {
		if (author.kind === "agent") return { id: raw.id, input: { kind: "agent", at, writer: author.session } };
		return { id: raw.id, input: { kind: author.kind === "person" ? "person" : "local", at } };
	}
	if (
		raw.kind === INPUT_ENTRY ||
		author !== undefined ||
		(model !== undefined && "role" in model && model.role === "user")
	) {
		return { id: raw.id, input: { kind: "unknown", at: at ?? Date.now() } };
	}
	return { id: raw.id };
}

function afterEntry(upTo: number) {
	// Durable allocates positive integer ids. An inclusive minimum of the next integer skips the committed prefix.
	return { minEntry: (upTo + 1) as EntryRecord["id"] };
}

/** Reads each transcript's new inputs and follows their authors. Both the cursor and the evidence survive a restart. */
export function chainTranscripts(self: Pick<StoreSelf<PiRoamPrincipal>, "table" | "tx">) {
	const transcripts = self.table(Transcript);
	let previousScan = Promise.resolve();
	return async (sessions: readonly SessionId[], ctx: Ctx<PiRoamPrincipal>): Promise<Evidence> => {
		const done = Promise.withResolvers<void>();
		const previous = previousScan;
		previousScan = done.promise;
		try {
			await previous;
			const evidence = new Map<SessionId, { present: boolean; inputs: readonly Input[] }>();
			const pending = [...sessions];
			for (const session of pending) {
				if (evidence.has(session)) continue;
				const saved = await self.tx((tx) => tx.get(transcripts, { session }), ctx);
				const latest = await readTranscript(session, saved, ctx);
				const inputs = (latest?.saved.inputs ?? saved?.inputs ?? []).map(({ input }) => input);
				evidence.set(session, { present: latest !== undefined, inputs });
				if (latest?.changed === true) {
					await self.tx(async (tx: Tx) => tx.put(transcripts, latest.saved), ctx);
				}
				for (const { writer } of inputs) {
					if (writer !== undefined && !evidence.has(writer)) pending.push(writer);
				}
			}
			return evidence;
		} finally {
			done.resolve();
		}
	};
}

const HandedOn = peersPlugin.table("chain-handed-on", {
	version: 1,
	columns: { thing: ThingId, task: str(), parent: SessionId, left: opt(bool()) },
	key: ["thing", "task"],
	indexes: { by_parent: ["parent"] },
});

export const ChildStatus = obj({
	thing: ThingId,
	task: str(),
	active: bool(),
	open: bool(),
	outcome: oneOf("pending", "lost", "ended"),
});

/** Keeps the direct parent of a start even after its outgoing link has been removed. */
export function chainChildren(self: Pick<StoreSelf<PiRoamPrincipal>, "table">, tasks: TaskTables) {
	const children = self.table(HandedOn);
	return {
		add: (tx: Tx, thing: ThingId, task: string, parent: SessionId) => tx.put(children, { thing, task, parent }),
		retain: async (tx: Tx, thing: ThingId) => {
			for await (const row of tx.rows(
				children,
				query(HandedOn).where((item) => eq(item.thing, thing)),
			)) {
				const child = await tasks.read(tx, thing, row.task);
				if (child === undefined) throw new Error("An onward task disappeared before its link.");
				tx.put(children, { ...row, left: childOutcome(child.record) !== "ended" });
			}
		},
		read: async (tx: Tx, parent: SessionId): Promise<Static<typeof ChildStatus>[]> => {
			const result: Static<typeof ChildStatus>[] = [];
			for await (const row of tx.rows(
				children,
				query(HandedOn).where((item) => eq(item.parent, parent)),
			)) {
				const { thing, task, left } = row;
				if (left !== undefined) {
					result.push({ thing, task, active: false, open: false, outcome: left ? "lost" : "ended" });
					continue;
				}
				const child = await tasks.read(tx, thing, task);
				if (child === undefined) throw new Error("The onward task has no outgoing record.");
				const record = child.record;
				result.push({
					thing,
					task,
					active: child.endedAt === undefined,
					open: await onwardOpen(
						record,
						async (input) => (await tasks.noticeResult(tx, { thing, id: inputNoticeId(task, input) })) !== null,
					),
					outcome: childOutcome(record),
				});
			}
			return result;
		},
	};
}

/** An input's work includes delivering its outcome, until the asker was told or can no longer be told. */
export async function onwardOpen(
	task: CallerTask,
	outcomeKnown: (input: string) => Promise<boolean>,
): Promise<boolean> {
	if (task.state === "lost") return false;
	if (task.state === "waiting" || task.state === "running" || task.state === "stopping") return true;
	for (const input of task.inputs) {
		if (input.phase !== "ended" || !(await outcomeKnown(input.id))) return true;
	}
	return false;
}

function childOutcome(task: CallerTask): Static<typeof ChildStatus>["outcome"] {
	const handedOn = task.handedOn;
	if (handedOn !== undefined && "left" in handedOn) return handedOn.left === 0 ? "ended" : "lost";
	if (handedOn !== undefined && "pending" in handedOn && handedOn.pending === 0) return "ended";
	if (task.state === "refused" || (task.state === "stopped" && handedOn === undefined)) return "ended";
	return task.linkEnd !== undefined || task.state === "lost" ? "lost" : "pending";
}

/** Lists sessions with a reported conversation, including helpers that have never asked for a link. */
export async function sessionsWithTranscripts(ctx: Ctx<PiRoamPrincipal>): Promise<SessionId[]> {
	const things = await ctx.get(Things, {});
	const pending: WorkspaceId[] = [await things.pi({}, ctx)];
	const sessions: SessionId[] = [];
	for (const workspace of pending) {
		const place = await ctx.get(Workspace, { workspace });
		const { rows } = await until(place.children, () => true, ctx);
		for (const row of rows) {
			if (row.kind !== SessionWorkspace.name) pending.push(row.workspace);
			else if (row.presence.kind === "present" && row.presence.summary !== null) {
				sessions.push(sessionOf(row.workspace));
			}
		}
	}
	return sessions;
}
