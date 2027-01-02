import { randomUUID } from "node:crypto";
import {
	arr,
	bool,
	type CheckRead,
	type Ctx,
	eq,
	evolveTable,
	type FacetHost,
	int,
	invalid,
	isChordError,
	json,
	lit,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	PluginError,
	queries,
	query,
	type Reference,
	SessionId,
	type Static,
	str,
	ThingId,
	ThingPlace,
	type Tx,
	union,
	unknown,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import { compile } from "@earendil-works/pi-schema";
import {
	Asked,
	ContactFailure,
	Id,
	OutgoingEnd,
	OutgoingInventoryEntry,
	OutgoingLink,
	OutgoingTask,
	TaskDetailsResult,
	Terms,
	Time,
} from "../contract.ts";
import {
	applyReports,
	type CallerEvent,
	type CallerTask,
	type LinkEnd,
	nextReports,
	nextToSend,
	step,
} from "../core/caller-task.ts";
import { readAnswer, TermsSchema, VERSIONS, type Terms as WireTerms } from "../core/wire.ts";
import { askAboutOlderRecords, OlderRecordsNotice } from "../notices.ts";
import { peersPlugin } from "../plugin.ts";
import { markTransactions, restoreMembers } from "../receiver/mark.ts";
import { IncomingStore } from "../receiver/store.ts";
import { toolTaskMethods, toolTaskReads } from "../tools/task-views.ts";
import { Actor, recordAsk } from "./act.ts";
import {
	ChildStatus,
	chainChildren,
	chainTranscripts,
	type Evidence,
	type Facts,
	FIRST_TASK,
	helperRoots,
	inspectChain,
	MAX_CHAIN_INPUTS,
	type ObservedExpiry,
	type Permission,
	permission,
	type ReachedSession,
	sessionsWithTranscripts,
} from "./chain.ts";
import {
	DeliveryResult,
	NoticeDelivery,
	NoticeKey,
	NoticeProgress,
	newestOutgoingTasks,
	noticeDelivery,
	PendingNotice,
	ReportCursor,
	ReportRequest,
	TaskRequest,
	taskTables,
	viewTask,
} from "./tasks.ts";

const forming = { terms: Terms, failure: opt(ContactFailure) } as const;
const linked = {
	...forming,
	remoteTerms: TermsSchema,
	version: int(),
	link: str(),
	lastAddress: str(),
	lastAnswerAt: Time,
} as const;
const key = union([obj({ token: str() }), obj({ sealed: Sealed })]);
const commonProgress = [
	obj({ step: lit("new") }),
	obj({ step: lit("redeeming"), ...forming, token: str(), enteredAt: Time }),
	obj({ step: lit("key-stored"), ...linked, token: str() }),
	obj({ step: lit("confirm-pending"), ...linked, token: str() }),
	obj({ step: lit("formed"), ...linked, token: str() }),
	obj({ step: lit("revoked"), ...linked, forgetAt: opt(Time) }),
	obj({ step: lit("failed"), terms: Terms, failure: ContactFailure }),
	obj({ step: lit("closing"), ...linked, key, forgetAt: opt(Time), why: opt(OutgoingEnd) }),
	obj({ step: lit("closed"), ...linked, confirmed: bool(), forgetAt: opt(Time), why: opt(OutgoingEnd) }),
] as const;
const abandoned = { step: lit("abandoned"), terms: Terms };
const progressV1 = union([...commonProgress, obj(abandoned)]);
const progress = union([...commonProgress, obj({ ...abandoned, why: opt(OutgoingEnd) })]);
const isProgress = compile(progress).check;

/** A link's durable progress. A pending confirmation may have reached the receiver. */
export type Progress = Static<typeof progress>;

const End = union([
	obj({ kind: lit("close"), why: OutgoingEnd }),
	obj({ kind: lit("removed"), forgetAt: Time, sealed: opt(Sealed) }),
	obj({ kind: lit("confirmed"), answer: obj(linked) }),
	obj({ kind: lit("revoked"), answer: opt(obj(linked)) }),
	obj({ kind: lit("give-up") }),
	obj({ kind: lit("forget") }),
]);
/** The events that end a link or advance its closing. */
export type End = Static<typeof End>;

const fields = {
	thing: ThingId,
	place: WorkspaceId,
	agentsMayUse: bool(),
	run: opt(str()),
	progress,
} as const;
const RecordSchema = obj({ ...fields, after: opt(ReportCursor), badPage: opt(bool()) });

/** What is kept for one outgoing thing. */
export type LinkRecord = Static<typeof RecordSchema>;

const View = obj({ link: OutgoingLink, agentsMayUse: bool() });
const AtThing = obj({ thing: ThingId });
const runFields = { thing: ThingId, run: str() };
const Run = obj(runFields);
type Run = Static<typeof Run>;
const ReadyTask = obj({ ...runFields, task: Id });
const Work = obj({ send: arr(TaskRequest), follow: opt(ReportRequest), lastAnswerAt: Time });
const Reply = union([obj({ failure: ContactFailure }), obj({ answer: unknown(), address: str() })]);
const Resume = peersPlugin.job("outgoing-resume", {
	version: 1,
	args: Run,
	result: obj({}),
});

/** Access to outgoing records on the local server. Only the view is projected onto the outgoing kind. */
export const OutgoingStore = peersPlugin.local("outgoing-store", {
	version: 1,
	params: {},
	members: {
		...toolTaskMethods,
		...restoreMembers,
		view: queries(View, { at: AtThing }),
		taskViews: queries(OutgoingTask, { at: AtThing }),
		inventory: queries(OutgoingInventoryEntry, { all: obj({}) }),
		taskDetails: method(obj({ thing: ThingId, task: Id, after: opt(int()) }), TaskDetailsResult),
		read: method(AtThing, union([RecordSchema, nul()])),
		write: method(obj({ row: RecordSchema, start: bool() })),
		markConfirmPending: method(RecordSchema, bool()),
		endLink: method(obj({ thing: ThingId, end: End, expectedRun: opt(str()) }), bool()),
		all: method(obj({}), arr(RecordSchema)),
		ask: method(obj({ thing: ThingId, request: TaskRequest, actor: Actor }), Asked),
		onwardChildren: method(SessionId, arr(ChildStatus)),
		onwardHelpers: method(SessionId, arr(SessionId)),
		work: method(Run, union([Work, nul()])),
		prepareTask: method(ReadyTask, union([TaskRequest, nul()])),
		taskReply: method(obj({ ...runFields, request: TaskRequest, reply: Reply }), bool()),
		reportReply: method(obj({ ...runFields, reply: Reply }), bool()),
		nextNotice: method(undefined, PendingNotice),
		markNotice: method(NoticeProgress, bool()),
		noticeResult: method(NoticeKey, union([DeliveryResult, nul()])),
		noticeDelivery: method(NoticeKey, NoticeDelivery),
	},
});

class PlaceGone extends Error {}

const LinksV1 = peersPlugin.table("outgoing-links", {
	version: 1,
	columns: { ...fields, progress: json(progressV1, { version: 1 }) },
	key: ["thing"],
});
const LinksV2 = evolveTable(LinksV1, (edit) =>
	edit.add("after", opt(json(ReportCursor, { version: 1 }))).add("badPage", opt(bool())),
);
const Links = evolveTable(LinksV2, (edit) =>
	edit.json(
		"progress",
		json(progress, {
			version: 2,
			migrate(old) {
				// Existing progress is valid without an end reason on its abandoned variant.
				if (!isProgress(old)) throw new Error("Invalid stored outgoing link progress");
				return old;
			},
		}),
	),
);

const NO_CONNECTION = { reason: "no-connection" } as const;
const REACHABLE = { reason: "reachable" } as const;

function viewOf(progress: Progress, badPage?: boolean): OutgoingLink {
	switch (progress.step) {
		case "new":
			return { state: "new" };
		case "redeeming":
			return { state: "forming", ...progress.terms, reachability: progress.failure ?? NO_CONNECTION };
		case "failed":
			return { state: "failed", ...progress.terms, reason: "unanswered", reachability: progress.failure };
		case "abandoned": {
			const { claimedName, addresses, limits } = progress.terms;
			return {
				state: "closed",
				why: progress.why ?? "administrator",
				claimedName,
				addresses,
				limits,
				confirmed: false,
			};
		}
		default: {
			const { claimedName, addresses, lifeDays } = progress.terms;
			const { limits, expiresAt } = progress.remoteTerms;
			const answered = { claimedName, addresses, limits, expiresAt, lastAnswerAt: progress.lastAnswerAt };
			const reachability = badPage ? { reason: "bad-answer" as const } : (progress.failure ?? REACHABLE);
			switch (progress.step) {
				case "key-stored":
				case "confirm-pending":
					return { state: "forming", ...answered, lifeDays, reachability };
				case "formed":
					return { state: "in-use", ...answered, reachability };
				case "revoked":
					return { state: "revoked", ...answered };
				case "closing":
					return { state: "closing", ...answered, why: progress.why ?? "administrator", reachability };
				case "closed":
					return {
						state: "closed",
						...answered,
						why: progress.why ?? "administrator",
						confirmed: progress.confirmed,
					};
			}
		}
	}
}

type FormedLink = LinkRecord & { progress: Extract<Linked, { step: "formed" }> };

/** Applies link terms and reachability from an authenticated answer (L6). */
export function answered(progress: Linked, terms: WireTerms, address: string, now: number) {
	const higher = VERSIONS.find((version) => version > progress.version && terms.versions.includes(version));
	return {
		lastAddress: address,
		lastAnswerAt: now,
		remoteTerms: terms.revision > progress.remoteTerms.revision ? terms : progress.remoteTerms,
		version: higher ?? progress.version,
		failure: undefined,
	};
}

/** Correlates the retry of a single ask, also when a stop replaces an input. */
export function requestKey(request: TaskRequest): string {
	return request.op === "input" ? `input:${request.input}` : request.op;
}

function taskEvent(request: TaskRequest, answer: unknown): { event: CallerEvent; terms: WireTerms } {
	if (request.op === "stop") {
		const read = readAnswer("stop", answer);
		const event: CallerEvent = read.ok
			? { kind: "stop-confirmed", result: read }
			: { kind: "refused", request, ...read };
		return { event, terms: read.terms };
	}
	const read = readAnswer(request.op, answer);
	const event: CallerEvent = read.ok
		? { kind: "confirmed", input: request.op === "start" ? request.task : request.input }
		: { kind: "refused", request, ...read };
	return { event, terms: read.terms };
}

type Closing = Extract<Progress, { step: "closing" }>;
type Linked = Extract<Progress, { step: "key-stored" | "confirm-pending" | "formed" | "closing" }>;

export function linkFields(progress: Linked) {
	const { terms, remoteTerms, version, link, lastAddress, lastAnswerAt, failure } = progress;
	return { terms, remoteTerms, version, link, lastAddress, lastAnswerAt, failure };
}

function closing(progress: Linked, why: OutgoingEnd): Closing {
	return {
		...linkFields(progress),
		step: "closing",
		why,
		key: progress.step === "closing" ? progress.key : { token: progress.token },
		forgetAt: progress.step === "closing" ? progress.forgetAt : undefined,
	};
}

/** The starting point for the first write to a newly created thing. */
export function newRecord(thing: ThingId, place: WorkspaceId): LinkRecord {
	return { thing, place, agentsMayUse: true, progress: { step: "new" } };
}

const isSession = compile(SessionId).check;

function receiverFacts(read: CheckRead, receiver: Reference<typeof IncomingStore>) {
	const { origins, links, history } = read(receiver.chainFacts);
	return {
		origin: (session) => origins.get({ session }),
		link: (thing) => links.get({ thing }),
		first: history.get(FIRST_TASK)?.firstTaskAt,
	} satisfies Facts;
}

/** Serves the outgoing rows and starts retry jobs in the same commit as the transitions that need them. */
export function serveOutgoingStore(
	host: FacetHost<PiRoamPrincipal>,
	resume: (args: Run, ctx: Ctx<PiRoamPrincipal>) => Promise<void>,
	recover: (ctx: Ctx<PiRoamPrincipal>) => Promise<void>,
	ready: Promise<void>,
): void {
	host.serve(OutgoingStore, (_params, self) => {
		const table = self.table(Links);
		const mark = markTransactions(self, "outgoing", ready);
		const tasks = taskTables(self);
		const { scan, helperEvidence } = chainTranscripts(self);
		const children = chainChildren(self, tasks);
		const runtime = self.registry(ServerRuntime);

		async function recordAgentAsk<T>(
			session: SessionId,
			ctx: Ctx<PiRoamPrincipal>,
			record: (check: (tx: Tx) => Permission) => Promise<T>,
		): Promise<T> {
			const receiver = await ctx.get(IncomingStore, {});
			await receiver.recover(ctx);
			let evidence: Evidence;
			try {
				evidence = await scan([session], ctx, MAX_CHAIN_INPUTS);
			} catch (error) {
				if (!(error instanceof PluginError) || error.code !== "not_allowed") throw error;
				// A concurrent ask may already have recorded the request by the time the scan refuses it.
				return record(() => {
					throw error;
				});
			}
			let expired: ObservedExpiry | undefined;
			function factsAt(read: CheckRead, now: number): Facts {
				const facts = receiverFacts(read, receiver);
				return {
					...facts,
					link: (thing) => {
						const link = facts.link(thing);
						if (link !== undefined && link.until > 0 && link.until <= now) {
							expired = { thing, expiryRevision: link.expiryRevision, at: now };
						}
						return link;
					},
				};
			}
			let result: Permission = { crossed: 1 };
			let refusal: PluginError | undefined;
			let reached: ReachedSession[] = [];
			try {
				await mark.read(async (tx) => {
					tx.check((read) => {
						refusal = undefined;
						reached = [];
						const now = Date.now();
						try {
							const checked = inspectChain(evidence, factsAt(read, now), session, now);
							reached = checked.observations();
							result = checked.permission();
						} catch (error) {
							if (!(error instanceof PluginError)) throw error;
							refusal = error;
						}
					});
				}, ctx);
				if (reached.length > 0) await receiver.rememberReaches(reached, ctx);
				return await record((tx) => {
					if (refusal !== undefined) throw refusal;
					tx.check((read) => {
						const now = Date.now();
						const latest = permission(evidence, factsAt(read, now), session, now);
						if (latest.parent !== result.parent || latest.crossed !== result.crossed) {
							throw new PluginError("not_allowed", "The session's onward permission changed during the ask.");
						}
					});
					return result;
				});
			} finally {
				// A Pi commit check can only read cached facts. Save its observation before the refusal leaves.
				if (expired !== undefined) await receiver.latchExpiry(expired, ctx);
			}
		}

		const notice = self.job(OlderRecordsNotice, {
			run: async (args, ctx) => {
				await mark.read((tx) => tx.get(table, { thing: args.thing }), ctx);
				await askAboutOlderRecords(args, ctx);
				return {};
			},
		});
		const retry = self.job(Resume, {
			run: async (args, ctx) => {
				await resume(args, ctx);
				return {};
			},
		});
		async function formed(tx: Tx, { thing, run }: Run): Promise<FormedLink | undefined> {
			const row = await tx.get(table, { thing });
			if (row?.run !== run || row.progress.step !== "formed") return undefined;
			return { ...row, progress: row.progress };
		}

		async function endLink(
			tx: Tx,
			row: LinkRecord,
			why: End,
			applied?: ReadonlyMap<string, CallerTask>,
			start = true,
		): Promise<boolean> {
			const { thing, progress } = row;
			const retained = "forgetAt" in progress && progress.forgetAt !== undefined;
			let next: Progress;
			let loss: LinkEnd | undefined;
			switch (why.kind) {
				case "close":
					if (
						why.why === "version" &&
						(progress.step === "key-stored" ||
							progress.step === "confirm-pending" ||
							progress.step === "formed" ||
							progress.step === "closing")
					) {
						next = {
							...linkFields(progress),
							step: "closed",
							why: "version",
							confirmed: false,
							forgetAt: progress.step === "closing" ? progress.forgetAt : undefined,
						};
						loss = "given-up";
					} else if (
						progress.step === "key-stored" ||
						progress.step === "confirm-pending" ||
						progress.step === "formed"
					) {
						next = closing(progress, why.why);
						if (why.why === "restored" || why.why === "gone-back") loss = why.why;
					} else if (why.why === "restored" && progress.step === "closing" && progress.why !== "restored") {
						next = { ...progress, why: "restored" };
						loss = "restored";
					} else if (progress.step === "redeeming" || progress.step === "failed") {
						next = { step: "abandoned", terms: progress.terms, why: why.why };
					} else {
						return false;
					}
					break;
				case "removed":
					if (retained) return false;
					if (progress.step === "closed" || progress.step === "revoked") {
						next = { ...progress, forgetAt: why.forgetAt };
					} else if (
						progress.step === "confirm-pending" ||
						progress.step === "formed" ||
						progress.step === "closing"
					) {
						if (why.sealed === undefined) throw new Error("A removed active link needs a sealed key");
						next = {
							...closing(
								progress,
								progress.step === "closing" ? (progress.why ?? "administrator") : "administrator",
							),
							key: { sealed: why.sealed },
							forgetAt: why.forgetAt,
						};
					} else {
						tx.delete(table, { thing });
						return true;
					}
					break;
				case "confirmed":
				case "give-up":
					if (progress.step !== "closing") return false;
					next = {
						...(why.kind === "confirmed" ? why.answer : linkFields(progress)),
						step: "closed",
						why: progress.why,
						confirmed: why.kind === "confirmed",
						forgetAt: progress.forgetAt,
					};
					loss = why.kind === "confirmed" ? "closed" : "given-up";
					break;
				case "revoked":
					if (progress.step !== "confirm-pending" && progress.step !== "formed" && progress.step !== "closing")
						return false;
					next = {
						...(why.answer ?? linkFields(progress)),
						step: "revoked",
						forgetAt: progress.step === "closing" ? progress.forgetAt : undefined,
					};
					loss = "revoked";
					break;
				case "forget":
					if (!retained) return false;
					await children.retain(tx, thing);
					tasks.forget(tx, thing);
					tx.delete(table, { thing });
					return true;
			}
			if (
				loss !== undefined &&
				!(progress.step === "closing" && (progress.why === "restored" || progress.why === "gone-back"))
			) {
				await tasks.endTasks(tx, thing, loss, Date.now(), applied);
			}
			const run = randomUUID();
			tx.put(table, { ...row, progress: next, run });
			if (loss === "gone-back") tx.start(notice, { thing, place: row.place }, { key: thing });
			if (start) tx.start(retry, { thing, run }, { key: run });
			return true;
		}

		async function endFromReply(
			tx: Tx,
			row: FormedLink,
			reason: LinkEnd,
			applied?: ReadonlyMap<string, CallerTask>,
		): Promise<void> {
			const { progress } = row;
			const end: End =
				reason === "revoked"
					? { kind: "revoked", answer: linkFields(progress) }
					: { kind: "close", why: "gone-back" };
			await endLink(tx, row, end, applied);
		}

		self.onLive(async (ctx) => {
			await mark.checked(ctx);
			await recover(ctx);
		});
		return {
			...toolTaskReads({ tx: mark.read }, tasks),
			checkRestore: ({ dataDir }, ctx) => mark.check(dataDir, ctx),
			recordRestore: ({ id }, ctx) =>
				mark.record(
					id,
					async (tx) => {
						const ended: ThingId[] = [];
						for await (const row of tx.rows(table, query(Links))) {
							if (await endLink(tx, row, { kind: "close", why: "restored" }, undefined, false))
								ended.push(row.thing);
						}
						return ended;
					},
					ctx,
				),
			flushRestore: (ctx) => mark.flush(ctx),
			view: self.queries(
				table,
				{
					map: ({ progress, agentsMayUse, badPage }) => ({ link: viewOf(progress, badPage), agentsMayUse }),
					reads: ["progress", "agentsMayUse", "badPage"],
				},
				{ at: ({ thing }) => query(Links).where((row) => eq(row.thing, thing)) },
			),
			taskViews: self.queries(
				tasks.tasks,
				{ map: viewTask, reads: ["task", "askedAt", "endedAt", "record", "revision"] },
				{ at: newestOutgoingTasks },
			),
			inventory: self.queries(
				table,
				{
					map: ({ thing, progress, badPage }): Static<typeof OutgoingInventoryEntry> => {
						const link = viewOf(progress, badPage);
						return { thing, state: link.state, ...("why" in link ? { why: link.why } : {}) };
					},
					reads: ["thing", "progress", "badPage"],
				},
				{ all: (_args: Record<never, never>) => query(Links) },
			),
			taskDetails: ({ thing, ...request }, ctx) => mark.read((tx) => tasks.details(tx, thing, request), ctx),
			read: (key, ctx) => mark.read(async (tx) => (await tx.get(table, key)) ?? null, ctx),
			write: ({ row, start }, ctx) =>
				mark.write((tx) => {
					tx.put(table, row);
					if (start && row.run !== undefined)
						tx.start(retry, { thing: row.thing, run: row.run }, { key: row.run });
					return null;
				}, ctx),
			markConfirmPending: async (row, ctx) => {
				try {
					const placement = await ctx.get(ThingPlace, { thing: row.thing });
					try {
						const place = placement.workspace?.value;
						if (!place) return false;
						const written = await mark.write(async (tx) => {
							const current = await tx.get(table, { thing: row.thing });
							if (current?.run !== row.run || current?.progress.step !== "key-stored") return false;
							tx.check(() => {
								if (placement.workspace?.value !== place) throw new PlaceGone();
							});
							tx.put(table, { ...row, place });
							return true;
						}, ctx);
						return written && placement.workspace?.value === place;
					} finally {
						placement.release();
					}
				} catch (error) {
					if (error instanceof PlaceGone || isChordError(error, "forbidden")) return false;
					throw error;
				}
			},
			endLink: ({ thing, end, expectedRun }, ctx) =>
				mark.write(async (tx) => {
					const row = await tx.get(table, { thing });
					if (row === undefined || (expectedRun !== undefined && row.run !== expectedRun)) return false;
					return endLink(tx, row, end);
				}, ctx),
			ask: async ({ thing, request, actor }, ctx) => {
				const record = (scope: Ctx, check: (tx: Tx) => Permission | undefined) =>
					mark.write(async (tx) => {
						const row = await tx.get(table, { thing });
						if (row?.progress.step !== "formed" || row.run === undefined) {
							throw invalid("args", "This link is not in use.");
						}
						const result = await recordAsk(
							tx,
							tasks,
							row,
							request,
							actor,
							Date.now(),
							() => check(tx),
							(parent) => children.add(tx, thing, request.task, parent),
						);
						if (result !== undefined) tx.start(retry, { thing, run: row.run }, { key: row.run });
						return result;
					}, scope);
				const initial = await record(ctx, () => (actor.agent ? undefined : { crossed: 1 }));
				if (initial !== undefined) return initial;
				const session = actor.key.slice("session:".length);
				if (!actor.key.startsWith("session:") || !isSession(session))
					throw new Error("An agent ask has no session.");
				return runtime.value.host.root(async (root) => {
					const result = await recordAgentAsk(session, root, (check) => record(root, check));
					if (result === undefined) throw new Error("The agent ask has no onward decision.");
					return result;
				}, ctx);
			},
			onwardChildren: (session, ctx) => mark.read((tx) => children.read(tx, session), ctx),
			onwardHelpers: (session, ctx) =>
				runtime.value.host.root(async (root) => {
					const receiver = await root.get(IncomingStore, {});
					const sessions = await sessionsWithTranscripts(root, { task: session });
					if (sessions.length === 0) return [];
					const evidence = await helperEvidence(session, sessions, root);
					let helpers: SessionId[] = [];
					await mark.read(async (tx) => {
						tx.check((read) => {
							const facts = receiverFacts(read, receiver);
							const now = Date.now();
							const rootOf = helperRoots(evidence, facts);
							helpers = sessions.filter((candidate) => rootOf(candidate, now) === session);
						});
					}, root);
					return helpers;
				}, ctx),
			work: (key, ctx) =>
				mark.read(async (tx) => {
					const link = await formed(tx, key);
					if (link === undefined) return null;
					const rows = await tasks.all(tx, key.thing);
					const send = Array.from(rows.values()).flatMap(({ record }) => nextToSend(record) ?? []);
					const follow = nextReports(
						Array.from(rows.values(), ({ record }) => record),
						link.after,
						false,
					);
					return { send, follow, lastAnswerAt: link.progress.lastAnswerAt };
				}, ctx),
			prepareTask: (key, ctx) =>
				mark.write(async (tx) => {
					if ((await formed(tx, key)) === undefined) return null;
					const row = await tasks.read(tx, key.thing, key.task);
					if (row === undefined) return null;
					const request = nextToSend(row.record);
					if (request === undefined) return null;
					const now = Date.now();
					const change = step(row.record, { kind: "sent", request }, now);
					tasks.save(tx, { ...row, attempts: row.attempts + 1 }, change.task, now, row.record);
					return request;
				}, ctx),
			taskReply: ({ thing, run, request, reply }, ctx) =>
				mark.write(async (tx) => {
					const link = await formed(tx, { thing, run });
					if (link === undefined) return false;
					const row = await tasks.read(tx, thing, request.task);
					if (row === undefined) throw new Error("A reply arrived for an unrecorded request.");
					const now = Date.now();
					const received = "answer" in reply ? taskEvent(request, reply.answer) : undefined;
					const event = received?.event ?? { kind: "no-answer" };
					const change = step(row.record, event, now);
					const fields =
						"answer" in reply && received !== undefined
							? answered(link.progress, received.terms, reply.address, now)
							: { failure: "failure" in reply ? reply.failure : undefined };
					const updated = { ...link, badPage: undefined, progress: { ...link.progress, ...fields } };
					if (change.linkEnd !== undefined) {
						await endFromReply(tx, updated, change.linkEnd);
						return false;
					}
					tx.put(table, updated);
					if (row.record !== change.task) tasks.save(tx, row, change.task, now, row.record);
					await tasks.tell(tx, thing, change.tell);
					const next = nextToSend(change.task);
					return next !== undefined && requestKey(next) === requestKey(request);
				}, ctx),
			reportReply: ({ thing, run, reply }, ctx) =>
				mark.write(async (tx) => {
					const link = await formed(tx, { thing, run });
					if (link === undefined) return false;
					const now = Date.now();
					if ("failure" in reply) {
						tx.put(table, {
							...link,
							badPage: undefined,
							progress: { ...link.progress, failure: reply.failure },
						});
						return true;
					}
					const answer = readAnswer("reports", reply.answer);
					const rows = await tasks.all(tx, thing);
					const current = new Map(Array.from(rows, ([id, { record }]) => [id, record]));
					let change: ReturnType<typeof applyReports>;
					try {
						change = applyReports(current, link.after, answer, now);
					} catch (error) {
						if (!(error instanceof Error) || error.message !== "Gap in the link's report page") throw error;
						tx.put(table, { ...link, badPage: true });
						return true;
					}
					tasks.recordReports(tx, thing, change.reports);
					await tasks.tell(tx, thing, change.tell);
					const updated = {
						...link,
						after: change.after,
						badPage: undefined,
						progress: { ...link.progress, ...answered(link.progress, answer.terms, reply.address, now) },
					};
					if (change.linkEnd !== undefined) {
						await endFromReply(tx, updated, change.linkEnd, change.tasks);
						return false;
					}
					for (const [id, row] of rows) {
						const task = change.tasks.get(id);
						if (task !== undefined && task !== row.record) tasks.save(tx, row, task, now, row.record);
					}
					tx.put(table, updated);
					return !answer.ok;
				}, ctx),
			all: (_args, ctx) =>
				mark.read(async (tx) => {
					const rows: LinkRecord[] = [];
					const ordered = query(Links).orderBy((row) => row.thing, "asc");
					for await (const row of tx.rows(table, ordered)) rows.push(row);
					return rows;
				}, ctx),
			nextNotice: async (ctx) => {
				const { notice } = await mark.write(tasks.nextNotice, ctx, ({ reordered }) => reordered);
				return notice;
			},
			markNotice: (progress, ctx) => mark.write((tx) => tasks.markNotice(tx, progress), ctx),
			noticeResult: (key, ctx) => mark.read((tx) => tasks.noticeResult(tx, key), ctx),
			noticeDelivery: (key, ctx) =>
				mark.read(async (tx) => noticeDelivery((await tasks.noticeResult(tx, key)) ?? undefined), ctx),
		};
	});
}
