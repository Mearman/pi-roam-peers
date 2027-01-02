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
export const OnwardLink = obj({ thing: ThingId, onward: bool(), until: int(), expiryRevision: int() });
export const ObservedExpiry = obj({ thing: ThingId, expiryRevision: int(), at: int() });
export type ObservedExpiry = Static<typeof ObservedExpiry>;
export const FirstTask = obj({ key: str(), firstTaskAt: int() });
export const FIRST_TASK = { key: "first-task" };

export type Evidence = ReadonlyMap<SessionId, { present: boolean; inputs: readonly Input[] }>;
export type Facts = {
	origin(session: SessionId): TaskOrigin | undefined;
	link(thing: ThingId): Pick<Static<typeof OnwardLink>, "onward" | "until"> | undefined;
	first: number | undefined;
};
type Reach = TaskOrigin | "unknown";
export const ReachedSession = obj({ session: SessionId, roots: arr(SessionId), unknown: bool() });
export type ReachedSession = Static<typeof ReachedSession>;

export type Permission = { crossed: number; parent?: SessionId };

export const MAX_CHAIN_INPUTS = 10_000;
const MAX_CHAIN_REACH_TRANSFERS = 100_000;

type Batch = { origins: TaskOrigin[]; inputs: [SessionId, Input][] };

function evidenceLimit(): never {
	throw new PluginError("not_allowed", "There is too much transcript evidence to check onward work.");
}

/** Classifies a genuinely new ask using the receiving server's transcript and task facts. */
export function permission(evidence: Evidence, facts: Facts, session: SessionId, now: number): Permission {
	return analyseChain(evidence, facts, session, now, false).permission();
}

/** Classifies an ask and its report ancestry from the same snapshot of the receiving server's facts. */
export function inspectChain(evidence: Evidence, facts: Facts, session: SessionId, now: number) {
	return analyseChain(evidence, facts, session, now, true);
}

function analyseChain(evidence: Evidence, facts: Facts, session: SessionId, now: number, observe: boolean) {
	const origins = new Map<SessionId, TaskOrigin | undefined>();
	const batches = new Map<number, Batch>();
	const reached = new Map<SessionId, Set<Reach>>();
	let inputCount = 0;
	let transfers = 0;

	function batch(at: number): Batch {
		const existing = batches.get(at);
		if (existing !== undefined) return existing;
		const created: Batch = { origins: [], inputs: [] };
		batches.set(at, created);
		return created;
	}

	function readOrigin(session: SessionId): void {
		if (origins.has(session)) return;
		const origin = facts.origin(session);
		origins.set(session, origin);
		if (origin !== undefined && origin.at <= now) batch(origin.at).origins.push(origin);
	}

	function add(session: SessionId, task: Reach): boolean {
		const tasks = reached.get(session);
		if (tasks === undefined) reached.set(session, new Set([task]));
		else {
			// Two distinct facts already rule out onward permission, here and for every subsequent recipient.
			if ((!observe && tasks.size === 2) || tasks.has(task)) return false;
			tasks.add(task);
		}
		return true;
	}

	readOrigin(session);
	if (evidence.size > MAX_CHAIN_INPUTS + 1) evidenceLimit();
	for (const [recipient, transcript] of evidence) {
		inputCount += transcript.inputs.length;
		if (inputCount > MAX_CHAIN_INPUTS) evidenceLimit();
		readOrigin(recipient);
		for (const input of transcript.inputs) {
			const { at, writer } = input;
			if (at > now) continue;
			if (writer !== undefined) readOrigin(writer);
			batch(at).inputs.push([recipient, input]);
		}
	}
	const ordered = Array.from(batches).sort(([left], [right]) => left - right);
	const first = facts.first;
	for (const [at, { origins, inputs }] of ordered) {
		const afterFirst = first !== undefined && first <= at;
		for (const origin of origins) add(origin.session, origin);
		const recipients = new Map<SessionId, Set<SessionId>>();
		for (const [recipient, input] of inputs) {
			if (input.kind === "unknown" && afterFirst) add(recipient, "unknown");
			if (input.writer === undefined) continue;
			const targets = recipients.get(input.writer);
			if (targets === undefined) recipients.set(input.writer, new Set([recipient]));
			else targets.add(recipient);
		}
		const pending = new Map(recipients);
		function queueWriter(session: SessionId): void {
			const targets = recipients.get(session);
			if (targets !== undefined) pending.set(session, targets);
		}
		function propagate(): void {
			for (const [writer, targets] of pending) {
				pending.delete(writer);
				const tasks = reached.get(writer);
				if (tasks === undefined) continue;
				for (const recipient of targets) {
					for (const task of tasks) {
						if (observe && ++transfers > MAX_CHAIN_REACH_TRANSFERS) evidenceLimit();
						if (add(recipient, task)) queueWriter(recipient);
					}
				}
			}
		}

		// Inputs with the same timestamp can carry one another's evidence. A newly reached task is queued only for this timestamp.
		propagate();
		if (afterFirst) {
			const missing = Array.from(recipients).filter(
				([writer]) => evidence.get(writer)?.present === false && !reached.has(writer),
			);
			for (const [, targets] of missing) {
				for (const target of targets) {
					if (add(target, "unknown")) queueWriter(target);
				}
			}
			// Missing authors supply unknown evidence at the write. It is not a permanent fact about the author.
			propagate();
		}
	}

	function tasksOf(session: SessionId): ReadonlySet<Reach> | undefined {
		return (
			reached.get(session) ??
			(evidence.get(session)?.present === false && first !== undefined && first <= now
				? new Set<Reach>(["unknown"])
				: undefined)
		);
	}

	return {
		permission(): Permission {
			const tasks = tasksOf(session);
			if (tasks === undefined) return { crossed: 1 };
			const task = tasks.values().next().value;
			const rootOf = helperRoots(evidence, { origin: (session) => origins.get(session) });
			if (
				tasks.size !== 1 ||
				task === undefined ||
				task === "unknown" ||
				task.ended ||
				rootOf(session, now) !== task.session ||
				!onlyFamily(evidence, ordered, rootOf, session, task.session)
			) {
				throw new PluginError("not_allowed", "A received task has reached this session.");
			}
			const link = facts.link(task.thing);
			if (link?.onward !== true || link.until <= now) {
				throw new PluginError("not_allowed", "The received task's link does not allow onward work.");
			}
			const crossed = task.crossed + 1;
			if (crossed > MAX_LINKS_CROSSED)
				throw new PluginError("too_many_links", "The task has crossed too many links.");
			return { crossed, parent: task.session };
		},
		observations(): ReachedSession[] {
			const observations: ReachedSession[] = [];
			for (const session of evidence.keys()) {
				const tasks = tasksOf(session);
				if (tasks === undefined) continue;
				const roots = Array.from(tasks).flatMap((task) => (task === "unknown" ? [] : [task.session]));
				observations.push({ session, roots, unknown: tasks.has("unknown") });
			}
			return observations;
		},
	};
}

/** Resolves helpers by their first input. Pi exposes no session maker. */
export function helperRoots(evidence: Evidence, facts: Pick<Facts, "origin">) {
	const inherited = new Map<SessionId, SessionId | undefined>();
	return (session: SessionId, before: number): SessionId | undefined => {
		const path = new Set<SessionId>();
		let root: SessionId | undefined;
		while (!path.has(session)) {
			const origin = facts.origin(session);
			if (origin !== undefined && origin.at <= before) {
				root = origin.session;
				break;
			}
			const first = evidence.get(session)?.inputs[0];
			if (first?.writer === undefined || first.at > before) break;
			if (inherited.has(session)) {
				root = inherited.get(session);
				break;
			}
			// Following the first input fixes the cutoff for this lookup, so its result can be shared.
			path.add(session);
			session = first.writer;
			before = first.at;
		}
		for (const session of path) inherited.set(session, root);
		return root;
	};
}

function onlyFamily(
	evidence: Evidence,
	ordered: readonly [number, Batch][],
	rootOf: ReturnType<typeof helperRoots>,
	session: SessionId,
	root: SessionId,
): boolean {
	if (evidence.get(session)?.present !== true) return false;
	const active = new Set([session]);
	// Going backwards visits each writer at its latest relevant cutoff, which also covers all earlier writes.
	for (const [at, { inputs }] of ordered.toReversed()) {
		const byRecipient = Map.groupBy(inputs, ([recipient]) => recipient);
		const pending = new Map(Array.from(byRecipient).filter(([recipient]) => active.has(recipient)));
		for (const records of pending.values()) {
			for (const [, { kind, writer }] of records) {
				if (kind === "local") continue;
				if (writer === undefined || evidence.get(writer)?.present !== true || rootOf(writer, at) !== root) {
					return false;
				}
				active.add(writer);
				const earlier = byRecipient.get(writer);
				if (earlier !== undefined) pending.set(writer, earlier);
			}
		}
	}
	return true;
}

type SavedTranscript = {
	positions: Static<typeof Position>[];
	inputs: Static<typeof AuthoredInput>[];
};
type TranscriptRow = SavedTranscript & { session: SessionId };

async function readTranscript(
	session: SessionId,
	previous: SavedTranscript | undefined,
	maxInputs: number,
	ctx: Ctx<PiRoamPrincipal>,
	firstOnly = false,
) {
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
			pages: for (;;) {
				const page = await reader.entries({ ...afterEntry(upTo), limit: 100, order: "ascending" }, ctx);
				for (const raw of page.items) {
					const { id, input } = transcriptInput(raw);
					upTo = id;
					if (input !== undefined) {
						inputs.set(id, input);
						if (firstOnly || inputs.size > maxInputs) break pages;
					}
				}
				if (!page.more) break;
			}
			if (upTo !== positions.get(conversation)) changed = true;
			positions.set(conversation, upTo);
			// Commit the first excess input and its position before the caller refuses the ask.
			if (inputs.size > maxInputs) break;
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
	function save(fresh: TranscriptRow, ctx: Ctx<PiRoamPrincipal>): Promise<TranscriptRow> {
		return self.tx(async (tx) => {
			const known = await tx.get(transcripts, { session: fresh.session });
			if (known === undefined) {
				tx.put(transcripts, fresh);
				return fresh;
			}
			// Either scan may have advanced a prefix while the other was reading from Pi.
			const positions = new Map(fresh.positions.map(({ conversation, upTo }) => [conversation, upTo]));
			for (const { conversation, upTo } of known.positions) {
				positions.set(conversation, Math.max(upTo, positions.get(conversation) ?? 0));
			}
			const inputs = new Map(fresh.inputs.map(({ id, input }) => [id, input]));
			for (const { id, input } of known.inputs) inputs.set(id, input);
			const merged = {
				session: fresh.session,
				positions: Array.from(positions, ([conversation, upTo]) => ({ conversation, upTo })),
				inputs: Array.from(inputs, ([id, input]) => ({ id, input })).sort((first, second) => first.id - second.id),
			};
			tx.put(transcripts, merged);
			return merged;
		}, ctx);
	}

	let previousScan = Promise.resolve();
	const scan = async (
		sessions: readonly SessionId[],
		ctx: Ctx<PiRoamPrincipal>,
		maxInputs: number,
	): Promise<Evidence> => {
		const done = Promise.withResolvers<void>();
		const previous = previousScan;
		previousScan = done.promise;
		try {
			await previous;
			// A saved prefix can already prove that the whole author graph exceeds the budget.
			const known = await self.tx(async (tx) => {
				const saved = new Map<SessionId, SavedTranscript | undefined>();
				const pending = new Set(sessions);
				let count = 0;
				for (const session of pending) {
					const row = await tx.get(transcripts, { session });
					saved.set(session, row);
					if (row === undefined) continue;
					count += row.inputs.length;
					if (count > maxInputs) evidenceLimit();
					for (const {
						input: { writer },
					} of row.inputs) {
						if (writer !== undefined) pending.add(writer);
					}
				}
				return saved;
			}, ctx);
			const evidence = new Map<SessionId, { present: boolean; inputs: readonly Input[] }>();
			const pending = new Set(sessions);
			let remaining = maxInputs;
			for (const session of pending) {
				const saved = known.has(session)
					? known.get(session)
					: await self.tx((tx) => tx.get(transcripts, { session }), ctx);
				if (saved !== undefined && saved.inputs.length > remaining) evidenceLimit();
				const latest = await readTranscript(session, saved, remaining, ctx);
				const recorded = latest?.changed === true ? await save(latest.saved, ctx) : (latest?.saved ?? saved);
				const inputs = (recorded?.inputs ?? []).map(({ input }) => input);
				remaining -= inputs.length;
				if (remaining < 0) evidenceLimit();
				evidence.set(session, { present: latest !== undefined, inputs });
				for (const { writer } of inputs) {
					if (writer !== undefined) pending.add(writer);
				}
			}
			return evidence;
		} finally {
			done.resolve();
		}
	};
	const cached = new Map<SessionId, SavedTranscript>();
	// Rest checks need only first inputs and never join the permission scan queue.
	const helperEvidence = async (
		task: SessionId,
		sessions: readonly SessionId[],
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<Evidence> => {
		const evidence = new Map<SessionId, { present: boolean; inputs: readonly Input[] }>();
		const pending = new Set(sessions);
		for (const session of pending) {
			if (session === task) continue;
			const previous = cached.get(session);
			let first = previous?.inputs[0]?.input;
			if (first === undefined) {
				const latest = await readTranscript(session, previous, Infinity, ctx, true);
				if (latest === undefined) {
					const saved = await self.tx((tx) => tx.get(transcripts, { session }), ctx);
					first = saved?.inputs[0]?.input;
				} else {
					cached.set(session, latest.saved);
					first = latest.saved.inputs[0]?.input;
					// A removed intermediary's first author may be needed after a restart.
					if (first?.writer !== undefined) await save(latest.saved, ctx);
				}
			}
			if (first?.writer !== undefined) pending.add(first.writer);
			// Helper roots only use each session's first input and the receiver's recorded task origins.
			evidence.set(session, { present: true, inputs: first === undefined ? [] : [first] });
		}
		return evidence;
	};
	return { scan, helperEvidence };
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
export async function sessionsWithTranscripts(
	ctx: Ctx<PiRoamPrincipal>,
	{ task, includeUnreported }: { task?: SessionId; includeUnreported?: boolean },
): Promise<SessionId[]> {
	const things = await ctx.get(Things, {});
	const pending: WorkspaceId[] = [await things.pi({}, ctx)];
	const sessions: SessionId[] = [];
	// Pi Roam 1.12 allocates UUIDv7 workspace ids. Equal timestamps can straddle creation or a restart.
	const created = /^([0-9a-f]{8}-[0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
	const taskTime = task === undefined ? undefined : created.exec(task)?.[1];
	for (const workspace of pending) {
		const place = await ctx.get(Workspace, { workspace });
		const { rows } = await until(place.children, () => true, ctx);
		for (const row of rows) {
			if (row.kind !== SessionWorkspace.name) {
				if (!row.leaf) pending.push(row.workspace);
				continue;
			}
			if (row.presence.kind === "present" && (includeUnreported === true || row.presence.summary !== null)) {
				const candidate = sessionOf(row.workspace);
				if (candidate === task) continue;
				const made = created.exec(candidate)?.[1];
				if (made !== undefined && taskTime !== undefined && made < taskTime) continue;
				sessions.push(candidate);
			}
		}
	}
	return sessions;
}

/** Classifies restored helpers from their first input without updating the transcript cache before startup. */
export async function restoredHelpers(
	roots: ReadonlySet<SessionId>,
	recorded: readonly SessionId[],
	origins: ReadonlyMap<SessionId, TaskOrigin>,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<SessionId[]> {
	// A helper that never asked for onward work can have a transcript but no reach row.
	const candidates = new Set([...recorded, ...(await sessionsWithTranscripts(ctx, { includeUnreported: true }))]);
	const pending = new Set(candidates);
	const evidence = new Map<SessionId, { present: boolean; inputs: readonly Input[] }>();
	for (const session of pending) {
		if (origins.has(session)) continue;
		const transcript = await readTranscript(session, undefined, Infinity, ctx, true);
		const input = transcript?.saved.inputs[0]?.input;
		evidence.set(session, { present: transcript !== undefined, inputs: input === undefined ? [] : [input] });
		if (input?.writer !== undefined) pending.add(input.writer);
	}
	const rootOf = helperRoots(evidence, { origin: (session) => origins.get(session) });
	const now = Date.now();
	return [...candidates].filter((session) => {
		const root = rootOf(session, now);
		return root !== undefined && root !== session && roots.has(root);
	});
}
