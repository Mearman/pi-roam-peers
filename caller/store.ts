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
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import { OutgoingLink, ReachFailure, Terms, Time } from "../contract.ts";
import { TermsSchema } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";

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
	obj({ step: lit("revoked"), ...linked }),
	obj({ step: lit("failed"), terms: Terms, failure: ReachFailure }),
	obj({ step: lit("closing"), ...linked, key, forgetAt: opt(Time) }),
	obj({ step: lit("closed"), ...linked, confirmed: bool() }),
	obj({ step: lit("abandoned"), terms: Terms }),
]);

/** A link's durable progress. A pending confirmation may have reached the receiver. */
export type Progress = Static<typeof progress>;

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
		forget: method(AtThing),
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
					return { state: "closing", ...answered, why: "administrator", reachability };
				case "closed":
					return { state: "closed", ...answered, why: "administrator", confirmed: progress.confirmed };
			}
		}
	}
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
						await self.tx((tx) => {
							tx.check(() => {
								if (placement.workspace?.value !== place) throw new PlaceGone();
							});
							tx.put(table, { ...row, place });
						}, ctx);
						return placement.workspace?.value === place;
					} finally {
						placement.release();
					}
				} catch (error) {
					if (error instanceof PlaceGone || isChordError(error, "forbidden")) return false;
					throw error;
				}
			},
			forget: (key, ctx) =>
				self.tx((tx) => {
					tx.delete(table, key);
					return null;
				}, ctx),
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
