import { randomUUID } from "node:crypto";
import {
	arr,
	bool,
	type Ctx,
	eq,
	type FacetHost,
	int,
	isChordError,
	json,
	lit,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	type Static,
	str,
	ThingId,
	ThingPlace,
	type Tx,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import { OutgoingEnd, OutgoingLink, ReachFailure, Terms, Time } from "../contract.ts";
import { TermsSchema } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import { endTasks } from "./tasks.ts";

const forming = { terms: Terms, failure: opt(ReachFailure) } as const;
const linked = {
	...forming,
	remoteTerms: TermsSchema,
	version: int(),
	link: str(),
	lastAddress: str(),
	lastAnswerAt: Time,
} as const;
const key = union([obj({ token: str() }), obj({ sealed: Sealed })]);
const progress = union([
	obj({ step: lit("new") }),
	obj({ step: lit("redeeming"), ...forming, token: str(), enteredAt: Time }),
	obj({ step: lit("key-stored"), ...linked, token: str() }),
	obj({ step: lit("confirm-pending"), ...linked, token: str() }),
	obj({ step: lit("formed"), ...linked, token: str() }),
	obj({ step: lit("revoked"), ...linked, forgetAt: opt(Time) }),
	obj({ step: lit("failed"), terms: Terms, failure: ReachFailure }),
	obj({ step: lit("closing"), ...linked, key, forgetAt: opt(Time), why: opt(OutgoingEnd) }),
	obj({ step: lit("closed"), ...linked, confirmed: bool(), forgetAt: opt(Time), why: opt(OutgoingEnd) }),
	obj({ step: lit("abandoned"), terms: Terms }),
]);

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
const RecordSchema = obj(fields);

/** What is kept for one outgoing thing. */
export type LinkRecord = Static<typeof RecordSchema>;

const View = obj({ link: OutgoingLink, agentsMayUse: bool() });
const AtThing = obj({ thing: ThingId });
const Run = obj({ thing: ThingId, run: str() });
type Run = Static<typeof Run>;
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
		view: queries(View, { at: AtThing }),
		read: method(AtThing, union([RecordSchema, nul()])),
		write: method(obj({ row: RecordSchema, start: bool() })),
		markConfirmPending: method(RecordSchema, bool()),
		endLink: method(obj({ thing: ThingId, end: End, expectedRun: opt(str()) }), bool()),
		all: method(obj({}), arr(RecordSchema)),
	},
});

class PlaceGone extends Error {}

const Links = peersPlugin.table("outgoing-links", {
	version: 1,
	columns: { ...fields, progress: json(progress, { version: 1 }) },
	key: ["thing"],
});

const NO_CONNECTION = { reason: "no-connection" } as const;
const REACHABLE = { reason: "reachable" } as const;

function viewOf(progress: Progress): OutgoingLink {
	switch (progress.step) {
		case "new":
			return { state: "new" };
		case "redeeming":
			return { state: "forming", ...progress.terms, reachability: progress.failure ?? NO_CONNECTION };
		case "failed":
			return { state: "failed", ...progress.terms, reason: "unanswered", reachability: progress.failure };
		case "abandoned": {
			const { claimedName, addresses, limits } = progress.terms;
			return { state: "closed", why: "administrator", claimedName, addresses, limits, confirmed: false };
		}
		default: {
			const { claimedName, addresses, lifeDays } = progress.terms;
			const { limits, expiresAt } = progress.remoteTerms;
			const answered = { claimedName, addresses, limits, expiresAt, lastAnswerAt: progress.lastAnswerAt };
			const reachability = progress.failure ?? REACHABLE;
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

/** Serves the outgoing rows and starts retry jobs in the same commit as the transitions that need them. */
export function serveOutgoingStore(
	host: FacetHost<PiRoamPrincipal>,
	resume: (args: Run, ctx: Ctx<PiRoamPrincipal>) => Promise<void>,
	recover: (ctx: Ctx<PiRoamPrincipal>) => Promise<void>,
): void {
	host.serve(OutgoingStore, (_params, self) => {
		const table = self.table(Links);
		const retry = self.job(Resume, {
			run: async (args, ctx) => {
				await resume(args, ctx);
				return {};
			},
		});
		async function endLink(tx: Tx, thing: ThingId, why: End, expectedRun?: string): Promise<boolean> {
			const row = await tx.get(table, { thing });
			if (row === undefined || (expectedRun !== undefined && row.run !== expectedRun)) return false;
			const progress = row.progress;
			const retained = "forgetAt" in progress && progress.forgetAt !== undefined;
			let next: Progress;
			let loseTasks = false;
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
						loseTasks = true;
					} else if (
						progress.step === "key-stored" ||
						progress.step === "confirm-pending" ||
						progress.step === "formed"
					) {
						next = closing(progress, why.why);
						loseTasks = why.why === "restored" || why.why === "gone-back";
					} else if (progress.step === "redeeming" || progress.step === "failed") {
						next = { step: "abandoned", terms: progress.terms };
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
					loseTasks = true;
					break;
				case "revoked":
					if (progress.step !== "confirm-pending" && progress.step !== "formed" && progress.step !== "closing")
						return false;
					next = {
						...(why.answer ?? linkFields(progress)),
						step: "revoked",
						forgetAt: progress.step === "closing" ? progress.forgetAt : undefined,
					};
					loseTasks = true;
					break;
				case "forget":
					if (!retained) return false;
					if (progress.step === "closing" && progress.why !== "restored" && progress.why !== "gone-back") {
						await endTasks(tx, thing);
					}
					tx.delete(table, { thing });
					return true;
			}
			if (
				loseTasks &&
				!(progress.step === "closing" && (progress.why === "restored" || progress.why === "gone-back"))
			) {
				await endTasks(tx, thing);
			}
			const run = randomUUID();
			tx.put(table, { ...row, progress: next, run });
			tx.start(retry, { thing, run }, { key: run });
			return true;
		}

		self.onLive(recover);
		return {
			view: self.queries(
				table,
				{
					map: ({ progress, agentsMayUse }) => ({ link: viewOf(progress), agentsMayUse }),
					reads: ["progress", "agentsMayUse"],
				},
				{ at: ({ thing }) => query(Links).where((row) => eq(row.thing, thing)) },
			),
			read: (key, ctx) => self.tx(async (tx) => (await tx.get(table, key)) ?? null, ctx),
			write: ({ row, start }, ctx) =>
				self.tx((tx) => {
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
						const written = await self.tx(async (tx) => {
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
			endLink: ({ thing, end, expectedRun }, ctx) => self.tx((tx) => endLink(tx, thing, end, expectedRun), ctx),
			all: (_args, ctx) =>
				self.tx(async (tx) => {
					const rows: LinkRecord[] = [];
					const ordered = query(Links).orderBy((row) => row.thing, "asc");
					for await (const row of tx.rows(table, ordered)) rows.push(row);
					return rows;
				}, ctx),
		};
	});
}
