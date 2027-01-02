// Receiver records contain vault references and the sealed redemption exchange.

import {
	arr,
	bool,
	type Context,
	type Ctx,
	cached,
	cachedFacts,
	eq,
	evolveTable,
	type FacetHost,
	gt,
	int,
	invalid,
	json,
	lit,
	lte,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	type Reference,
	reportWarning,
	type Schema,
	SessionId,
	type Static,
	str,
	ThingId,
	type Tx,
	unknown as Unknown,
	union,
	until,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { Sealed as SealedKey, Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { FirstTask, ObservedExpiry, OnwardLink, ReachedSession, restoredHelpers, TaskOrigin } from "../caller/chain.ts";
import {
	Id,
	IncomingEnd,
	IncomingInventoryEntry,
	IncomingLink,
	IncomingTask,
	LifeDays,
	Limits,
	TaskDetailsResult,
} from "../contract.ts";
import { fromBase64url, randomBytes, toBase64url } from "../core/bytes.ts";
import { CoreError } from "../core/error.ts";
import { answerRedemption, readRedemption, sameRedemption } from "../core/pairing.ts";
import { TaskRequestSchema, VERSION, VERSIONS } from "../core/wire.ts";
import { askAboutOlderRecords, OlderRecordsNotice } from "../notices.ts";
import { peersPlugin } from "../plugin.ts";
import { markTransactions, restoreMembers } from "./mark.ts";
import { CONFIRM_LIFETIME_MS, makeOffer, redemptionOffer } from "./offer.ts";
import { taskSessions } from "./session.ts";
import { LaneEvent, LaneRow, Placement, TaskKey, TaskKeyFields } from "./task-records.ts";
import { Access, DeliveryKey, LaneIndex, ReportCursor, ReportPage, taskRecords } from "./tasks.ts";

const SealedFields = { v: lit(VERSION), salt: str(), box: str() };
const Sealed = obj(SealedFields);
const Redeem = obj({ ...SealedFields, offer: str() });
const Offer = obj({
	id: str(),
	person: PersonId,
	receiver: str(),
	publicKey: str(),
	secret: str(),
	privateKey: str(),
	endsAt: int(),
});
const Pending = obj({
	request: Redeem,
	publicKey: str(),
	answer: Sealed,
	endsAt: int(),
});
const Link = obj({
	id: str(),
	key: str(),
	sealedKey: opt(SealedKey),
	version: opt(int()),
	person: PersonId,
	claimedName: str(),
	expiresAt: int(),
	revision: int(),
	expired: bool(),
	pending: opt(Pending),
	ended: opt(IncomingEnd),
	closedByCaller: opt(bool()),
	firstToldAt: opt(int()),
	callerTold: bool(),
	lastAskedAt: opt(int()),
});
const Settings = { limits: Limits, lifeDays: LifeDays };
const Columns = {
	thing: ThingId,
	place: WorkspaceId,
	offerId: str(),
	linkId: str(),
	deadline: int(),
};
const Row = obj({ ...Columns, ...Settings, expiryRevision: opt(int()), offer: opt(Offer), link: opt(Link) });
export type IncomingRow = Static<typeof Row>;
type Row = IncomingRow;
type Link = Static<typeof Link>;
const LinksV1 = peersPlugin.table("incoming-links", {
	version: 1,
	columns: {
		...Columns,
		limits: json(Limits, { version: 1 }),
		lifeDays: int(),
		offer: opt(json(Offer, { version: 1 })),
		link: opt(json(Link, { version: 1 })),
	},
	key: ["thing"],
	indexes: { by_offer: ["offerId"], by_link: ["linkId"], by_deadline: ["deadline"] },
});

// Chord requires non-optional index columns. Neither an empty id nor this deadline is a valid lookup.
const NO_ID = "";
const NO_DEADLINE = Number.MAX_SAFE_INTEGER;

export const Links = evolveTable(LinksV1, (edit) =>
	edit.add("expiryRevision", opt(int())).rows(({ deadline, link }) => ({
		deadline: link === undefined || link.sealedKey !== undefined ? deadline : linkDeadline(link),
	})),
);

const ThingField = { thing: ThingId };
const Thing = obj(ThingField);
const Ops = oneOf("invalid", "confirm", "start", "input", "stop", "reports", "close");
const Decision = oneOf("invalid", "confirmed", "closed", "waiting", "expired", "revoked", "gone_back", "dispatch");
const Checked = obj({ decision: Decision, row: Row });
const nullable = <S extends Schema>(schema: S) => union([schema, nul()]);

/** The receiver's local store and the only writer of incoming link records. */
export const IncomingStore = peersPlugin.local("incoming-store", {
	version: 2,
	params: {},
	members: {
		...restoreMembers,
		stopRestored: method(),
		noticeLinks: method(undefined, arr(ThingId)),
		restoredSession: method(obj({ session: str() }), bool()),
		links: queries(IncomingLink, { ofThing: Thing }),
		inventory: queries(IncomingInventoryEntry, { all: obj({}) }),
		taskViews: queries(IncomingTask, { at: Thing }),
		taskDetails: method(obj({ ...ThingField, task: Id, after: opt(int()) }), TaskDetailsResult),
		create: method(obj({ ...ThingField, place: WorkspaceId, ...Settings })),
		remove: method(Thing),
		endLink: method(obj({ ...ThingField, why: IncomingEnd })),
		setLimits: method(obj({ ...ThingField, limits: Limits })),
		setExpiry: method(obj({ ...ThingField, lifeDays: LifeDays })),
		publish: method(
			obj({ ...ThingField, person: PersonId, receiver: str(), origins: arr(str()) }),
			obj({ code: str(), omittedAddresses: arr(str()) }),
		),
		withdraw: method(Thing),
		redeem: method(Redeem, nullable(Sealed)),
		byLink: method(obj({ id: str() }), nullable(Row)),
		check: method(
			obj({ ...ThingField, id: str(), op: Ops, goneBack: bool(), taskHandler: opt(bool()) }),
			nullable(Checked),
		),
		taskRequest: method(obj({ ...ThingField, id: str(), request: TaskRequestSchema, access: Access }), Unknown()),
		taskEvent: method(obj({ ...TaskKeyFields, event: LaneEvent, generation: opt(int()) }), bool()),
		receivedTaskOf: method(obj({ session: SessionId }), union([TaskKey, lit("blocked"), nul()])),
		laneRow: method(TaskKey, nullable(LaneRow)),
		placement: method(obj({ ...TaskKeyFields, input: str() }), nullable(Placement)),
		deliveryGeneration: method(TaskKey, nullable(int())),
		laneIndex: method(undefined, LaneIndex),
		reportPage: method(obj({ ...ThingField, id: str(), after: opt(ReportCursor) }), nullable(ReportPage)),
		take: method(DeliveryKey, bool()),
		releaseDelivery: method(DeliveryKey),
		rememberReaches: method(arr(ReachedSession)),
		firstTaskAt: method(undefined, nullable(int())),
		latchExpiry: method(ObservedExpiry),
		chainFacts: cached(
			cachedFacts({
				origins: { row: TaskOrigin, key: ["session"] },
				history: { row: FirstTask, key: ["key"] },
				links: { row: OnwardLink, key: ["thing"] },
			}),
		),
		recover: method(),
		sweep: method(),
	},
});

function shown(row: Row): IncomingLink {
	const { offer, link, limits, lifeDays } = row;
	if (link === undefined) {
		if (offer === undefined) return { state: "new" };
		return { state: "offered", offerEndsAt: offer.endsAt, limits, lifeDays, person: offer.person };
	}
	const { person, claimedName, expiresAt, lastAskedAt } = link;
	const facts = { person, claimedName, limits, expiresAt };
	if (link.ended !== undefined) {
		return { state: "ended", why: link.ended, callerTold: link.callerTold, lastAskedAt, ...facts };
	}
	if (lastAskedAt === undefined) return { state: "waiting", ...facts };
	return { state: link.expired ? "expired" : "in-use", lastAskedAt, ...facts };
}

/** Drops the retry material together with the offer's routing index. The vault entries are retired after commit. */
function withoutOffer(row: Row): Row {
	return { ...row, offer: undefined, offerId: NO_ID, deadline: NO_DEADLINE };
}

async function retire(secrets: Reference<typeof Secrets>, row: Row, ctx: Context): Promise<void> {
	if (row.offer === undefined) return;
	const { thing, offer } = row;
	await secrets.remove({ thing, token: offer.secret }, ctx);
	await secrets.remove({ thing, token: offer.privateKey }, ctx);
}

const BATCH_SIZE = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const INITIAL_REVISION = 1;
const REMOVAL_RETENTION_MS = 30 * DAY_MS;

function linkDeadline(link: Link): number {
	if (link.ended !== undefined || link.expired) return NO_DEADLINE;
	return link.pending?.endsAt ?? link.expiresAt;
}

function supported(link: Link): boolean {
	// Rows written before version was stored were all formed in version 1.
	return VERSIONS.some((version) => version === (link.version ?? 1));
}

export function serveIncomingStore(
	host: FacetHost<PiRoamPrincipal>,
	linkEnded: (thing: Row["thing"]) => void,
	ready: Promise<void>,
): void {
	host.serve(IncomingStore, (_params, self) => {
		const links = self.table(Links);
		const runtime = self.registry(ServerRuntime);
		const mark = markTransactions(self, "incoming", ready);
		const notice = self.job(OlderRecordsNotice, {
			run: async (args, ctx) => {
				await mark.read((tx) => tx.get(links, { thing: args.thing }), ctx);
				await askAboutOlderRecords(args, ctx);
				return {};
			},
		});
		const tasks = taskRecords(self, mark, links, Links, linkEnded, endLink, latchExpiry);
		const chainLinks = self.cache(links, {
			columns: ["thing", "limits", "link", "expiryRevision"],
			schema: OnwardLink,
			map: ({ thing, limits, link, expiryRevision }) => ({
				thing,
				onward: limits.onward,
				until: link === undefined || link.expired || link.ended !== undefined ? 0 : link.expiresAt,
				expiryRevision: expiryRevision ?? INITIAL_REVISION,
			}),
		});
		let recovered: Promise<void> | undefined;
		let blockedSessions = new Set<string>();

		function latchExpiry(tx: Tx, row: Row, link: Link, now: number): Link {
			if (link.ended !== undefined || link.expired || now < link.expiresAt) return link;
			const expired = { ...link, expired: true };
			tx.put(links, { ...row, link: expired, deadline: linkDeadline(expired) });
			return expired;
		}

		async function endLink(
			tx: Tx,
			thing: Row["thing"],
			why: IncomingEnd,
			closedByCaller = false,
		): Promise<Row | undefined> {
			const row = await tx.get(links, { thing });
			const link = row?.link;
			if (row === undefined || link === undefined || link.ended !== undefined) return row;
			await tasks.stopTasks(tx, thing);
			const next = { ...withoutOffer(row), link: { ...link, pending: undefined, ended: why, closedByCaller } };
			tx.put(links, next);
			if (why === "gone-back") tx.start(notice, { thing, place: row.place }, { key: thing });
			return next;
		}

		function forget(tx: Tx, thing: Row["thing"]): void {
			tx.delete(links, { thing });
			tasks.remove(tx, thing);
		}

		async function retireLocal(tx: Tx, thing: Row["thing"], now: number): Promise<void> {
			const ended = await endLink(tx, thing, "revoked");
			if (ended?.link !== undefined && (await tasks.stopsPending(tx, thing))) {
				// Only the lane can stop a session safely. Keep its work until it has recorded the stop.
				tx.put(links, { ...ended, linkId: NO_ID, deadline: now, link: { ...ended.link, sealedKey: undefined } });
			} else {
				forget(tx, thing);
			}
		}

		async function changeTerms(thing: Row["thing"], change: (row: Row) => Row, ctx: Ctx): Promise<null> {
			return mark.write(async (tx) => {
				const row = await tx.get(links, { thing });
				if (row === undefined || row.link?.ended !== undefined) throw invalid("args", "This link has ended");
				const next = change(row);
				if (next.link !== undefined) {
					next.link = { ...next.link, revision: next.link.revision + 1 };
					next.deadline = linkDeadline(next.link);
				}
				tx.put(links, next);
				return null;
			}, ctx);
		}

		const recover = async (ctx: Ctx): Promise<null> => {
			recovered ??= (async () => {
				await tasks.moveInputBodies(ctx);
				await tasks.recoverOrigins(ctx);
				let after: Row["thing"] | undefined;
				for (;;) {
					const cursor = after;
					const all = query(Links).orderBy((row) => row.thing, "asc");
					const remaining = cursor === undefined ? all : all.where((row) => gt(row.thing, cursor));
					const page = await mark.read((tx) => tx.page(links, remaining, BATCH_SIZE), ctx);
					const sealedPlaces = page.items
						.filter((row) => row.link?.sealedKey !== undefined)
						.map((row) => row.place);
					const standingPlaces = new Set<Row["place"]>();
					if (sealedPlaces.length > 0) {
						const things = await ctx.get(Things, {});
						for (const { workspace } of await things.archivedOf({ workspaces: sealedPlaces }, ctx)) {
							standingPlaces.add(workspace);
						}
					}
					for (const row of page.items) {
						after = row.thing;
						await mark.write((tx) => tasks.restoreTaskTimes(tx, row.thing), ctx);
						if (row.link?.sealedKey !== undefined) {
							if (standingPlaces.has(row.place)) {
								await mark.write((tx) => retireLocal(tx, row.thing, Date.now()), ctx);
							}
							continue;
						}
						const current =
							row.link !== undefined && row.link.ended === undefined && !supported(row.link)
								? await mark.write((tx) => endLink(tx, row.thing, "version"), ctx)
								: row;
						if (current === undefined) continue;
						if (current !== row && current.link?.ended !== undefined) linkEnded(row.thing);
						const secrets = await ctx.get(Secrets, {});
						const tokens = [
							...(current.offer === undefined ? [] : [current.offer.secret, current.offer.privateKey]),
							...(current.link === undefined ? [] : [current.link.key]),
						];
						await secrets.keepOnly({ thing: row.thing, tokens }, ctx);
					}
					if (page.items.length < BATCH_SIZE) return;
				}
			})();
			const work = recovered;
			try {
				await work;
			} catch (error) {
				if (recovered === work) recovered = undefined;
				throw error;
			}
			return null;
		};

		return {
			...tasks.methods,
			receivedTaskOf: async (key, ctx) => {
				await recover(ctx);
				return tasks.methods.receivedTaskOf(key, ctx);
			},
			chainFacts: { ...tasks.facts, links: chainLinks },
			checkRestore: ({ dataDir }, ctx) => mark.check(dataDir, ctx),
			recordRestore: ({ id }, ctx) =>
				mark.record(
					id,
					async (tx) => {
						const ended: ThingId[] = [];
						for await (const row of tx.rows(links, query(Links))) {
							if (row.link === undefined) {
								if (row.offer !== undefined) tx.put(links, withoutOffer(row));
							} else if (row.link.ended === undefined) {
								await endLink(tx, row.thing, "restored");
								ended.push(row.thing);
							}
						}
						return ended;
					},
					ctx,
				),
			flushRestore: (ctx) => mark.flush(ctx),
			noticeLinks: (ctx) =>
				mark.read(async (tx) => {
					const active: ThingId[] = [];
					for await (const row of tx.rows(links, query(Links))) {
						if (row.link !== undefined && row.link.ended === undefined) active.push(row.thing);
					}
					return active;
				}, ctx),
			stopRestored: async (ctx) => {
				const { roots, targets, knownOrigins, candidates } = await self.tx(tasks.restoreSessions, ctx);
				if (roots.size === 0) return null;
				const host = runtime.value.host;
				const helpers = await host.root((root) => restoredHelpers(roots, candidates, knownOrigins, root), ctx);
				blockedSessions = new Set([...roots, ...helpers]);
				const sessions = taskSessions(host, () => 0, ctx);
				for (const target of targets) await sessions.stop(target);
				await sessions.stopHelpers(helpers);
				return null;
			},
			restoredSession: async ({ session }, ctx) => {
				await mark.checked(ctx);
				return blockedSessions.has(session);
			},
			links: self.queries(
				links,
				{ map: shown, reads: ["offer", "link", "limits", "lifeDays"] },
				{
					ofThing: ({ thing }) => query(Links).where((row) => eq(row.thing, thing)),
				},
			),
			inventory: self.queries(
				links,
				{
					map: (row): Static<typeof IncomingInventoryEntry> => {
						const link = shown(row);
						return { thing: row.thing, state: link.state, ...(link.state === "ended" ? { why: link.why } : {}) };
					},
					reads: ["thing", "offer", "link"],
				},
				{ all: (_args: Record<never, never>) => query(Links) },
			),
			create: (row, ctx) =>
				mark.write(async (tx) => {
					if ((await tx.get(links, { thing: row.thing })) === undefined) {
						tx.put(links, { ...row, offerId: NO_ID, linkId: NO_ID, deadline: NO_DEADLINE });
					}
					return null;
				}, ctx),
			remove: async ({ thing }, ctx) => {
				const removedAt = Date.now();
				const previous = await mark.read((tx) => tx.get(links, { thing }), ctx);
				if (previous === undefined) return null;
				const things = await ctx.get(Things, {});
				if (
					previous.link === undefined ||
					previous.linkId === NO_ID ||
					(await things.archivedOf({ workspaces: [previous.place] }, ctx)).length > 0
				) {
					await mark.write((tx) => retireLocal(tx, thing, removedAt), ctx);
					if (previous.link !== undefined) linkEnded(thing);
					// Pi removes the thing's vault tokens after this hook. No sealed copy is kept.
					return null;
				}
				const row = await mark.write((tx) => endLink(tx, thing, "revoked"), ctx);
				const link = row?.link;
				if (link === undefined || link.sealedKey !== undefined) return null;
				linkEnded(thing);
				// Pi retires the thing's vault tokens after its deleted hook completes.
				const secrets = await ctx.get(Secrets, {});
				const sealedKey = await withSecret(
					secrets,
					{ thing, token: link.key },
					(value) => secrets.seal({ value }, ctx),
					ctx,
				);
				return mark.write(async (tx) => {
					const current = await tx.get(links, { thing });
					if (current?.link !== undefined && current.link.sealedKey === undefined) {
						tx.put(links, {
							...current,
							deadline: removedAt + REMOVAL_RETENTION_MS,
							link: { ...current.link, sealedKey },
						});
					}
					return null;
				}, ctx);
			},
			endLink: async ({ thing, why }, ctx) => {
				const previous = await mark.write(async (tx) => {
					const row = await tx.get(links, { thing });
					if (row === undefined) return undefined;
					if (row.link === undefined) tx.put(links, withoutOffer(row));
					else await endLink(tx, thing, why);
					return row;
				}, ctx);
				if (previous?.link !== undefined) linkEnded(thing);
				if (previous?.offer !== undefined) await retire(await ctx.get(Secrets, {}), previous, ctx);
				return null;
			},
			setLimits: ({ thing, limits }, ctx) => changeTerms(thing, (row) => ({ ...row, limits }), ctx),
			setExpiry: ({ thing, lifeDays }, ctx) =>
				changeTerms(
					thing,
					(row) =>
						row.link === undefined
							? { ...row, lifeDays }
							: {
									...row,
									expiryRevision: row.link.revision + 1,
									link: {
										...row.link,
										expiresAt: Date.now() + lifeDays * DAY_MS,
										expired: false,
									},
								},
					ctx,
				),
			latchExpiry: async ({ thing, expiryRevision, at }, ctx) => {
				await mark.write(
					async (tx) => {
						const row = await tx.get(links, { thing });
						const link = row?.link;
						if (
							row === undefined ||
							link === undefined ||
							(row.expiryRevision ?? INITIAL_REVISION) !== expiryRevision
						) {
							return false;
						}
						return latchExpiry(tx, row, link, at) !== link;
					},
					ctx,
					(changed) => changed,
				);
				return null;
			},
			recover,
			publish: async ({ thing, person, receiver, origins }, ctx) => {
				const current = await mark.read((tx) => tx.get(links, { thing }), ctx);
				if (current === undefined || current.link !== undefined)
					throw invalid("args", "This link cannot be offered");
				await recover(ctx);
				// Secrets.put requires the built-in vault's seed to have completed, even after a vault migration.
				const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
				await until(vault.thing, (id) => id !== "", ctx);
				const secrets = await ctx.get(Secrets, {});
				const { offer, privateKey, code, omittedAddresses } = makeOffer({
					...current,
					receiver,
					origins,
					now: Date.now(),
				});
				const fresh: string[] = [];
				let deciding = false;
				try {
					const secret = await secrets.put({ thing, value: offer.secret }, ctx);
					fresh.push(secret);
					const token = await secrets.put({ thing, value: privateKey }, ctx);
					fresh.push(token);
					deciding = true;
					const previous = await mark.write(async (tx) => {
						const row = await tx.get(links, { thing });
						if (row === undefined || row.link !== undefined) return undefined;
						const id = toBase64url(offer.id);
						tx.put(links, {
							...row,
							offerId: id,
							deadline: offer.codeExpiresAt,
							offer: {
								id,
								receiver,
								person,
								publicKey: toBase64url(offer.key),
								secret,
								privateKey: token,
								endsAt: offer.codeExpiresAt,
							},
						});
						return row;
					}, ctx);
					if (previous === undefined) {
						deciding = false;
						throw invalid("args", "This link cannot be offered");
					}
					await retire(secrets, previous, ctx);
					return { code, omittedAddresses };
				} finally {
					offer.secret.fill(0);
					privateKey.fill(0);
					// A failed commit acknowledgement leaves the token for startup reconciliation.
					if (!deciding) for (const token of fresh) await secrets.remove({ thing, token }, ctx);
				}
			},
			withdraw: async ({ thing }, ctx) => {
				const removed = await mark.write(async (tx) => {
					const row = await tx.get(links, { thing });
					if (row?.offer === undefined || row.link !== undefined) return undefined;
					tx.put(links, withoutOffer(row));
					return row;
				}, ctx);
				if (removed !== undefined) await retire(await ctx.get(Secrets, {}), removed, ctx);
				return null;
			},
			redeem: async (message, ctx) => {
				const found = await mark.read(
					async (tx) =>
						(
							await tx.page(
								links,
								query(Links).where((row) => eq(row.offerId, message.offer)),
								1,
							)
						).items[0],
					ctx,
				);
				const id = fromBase64url(message.offer, 16);
				const offer = found?.offer;
				const now = Date.now();
				const pending = found?.link?.pending;
				const active = offer !== undefined && (pending === undefined ? now < offer.endsAt : now < pending.endsAt);
				if (found === undefined || offer === undefined || !active) {
					checkStranger(id, message);
					return null;
				}
				const { thing } = found;
				try {
					const answer = await withReceiverKey(ctx, { thing, token: offer.secret }, async (secret, secrets) => {
						const redemption = readRedemption({ id, secret }, message);
						if ((await (await ctx.get(Things, {})).kindOf({ thing }, ctx)) === null) return null;
						if (pending !== undefined) {
							return mark.read(async (tx) => {
								const row = await tx.get(links, { thing });
								const retry = row?.link?.pending;
								return retry !== undefined &&
									Date.now() < retry.endsAt &&
									sameRedemption(retry.request, message)
									? retry.answer
									: null;
							}, ctx);
						}
						const formed = await withReceiverKey(ctx, { thing, token: offer.privateKey }, (privateKey) =>
							answerRedemption(
								{
									...redemptionOffer(
										{
											id,
											secret,
											key: fromBase64url(offer.publicKey, 32),
											receiver: offer.receiver,
											limits: found.limits,
											lifeDays: found.lifeDays,
										},
										offer.endsAt,
									),
									privateKey,
								},
								redemption,
								randomBytes,
								{ redeemedAt: now, revision: INITIAL_REVISION, versions: [...VERSIONS] },
							),
						);
						if (formed === undefined) return null;
						let key: string;
						try {
							key = await secrets.put({ thing, value: formed.linkKey }, ctx);
						} finally {
							formed.linkKey.fill(0);
						}
						const result = await mark.write(async (tx) => {
							const row = await tx.get(links, { thing });
							if (row?.offerId !== message.offer) return { answer: null, kept: false };
							const prior = row.link?.pending;
							if (prior !== undefined)
								return {
									answer:
										Date.now() < prior.endsAt && sameRedemption(prior.request, message) ? prior.answer : null,
									kept: false,
								};
							if (
								Date.now() >= offer.endsAt ||
								row.lifeDays !== found.lifeDays ||
								row.limits.followUps !== found.limits.followUps ||
								row.limits.tasksAtOnce !== found.limits.tasksAtOnce ||
								row.limits.onward !== found.limits.onward
							)
								return { answer: null, kept: false };
							const linkId = toBase64url(formed.link);
							const deadline = now + CONFIRM_LIFETIME_MS;
							tx.put(links, {
								...row,
								linkId,
								deadline,
								link: {
									id: linkId,
									key,
									version: VERSION,
									person: offer.person,
									claimedName: redemption.name,
									expiresAt: now + row.lifeDays * DAY_MS,
									revision: INITIAL_REVISION,
									expired: false,
									pending: {
										request: message,
										publicKey: toBase64url(redemption.pub),
										answer: formed.answer,
										endsAt: deadline,
									},
									callerTold: false,
								},
							});
							return { answer: formed.answer, kept: true };
						}, ctx);
						if (!result.kept) await secrets.remove({ thing, token: key }, ctx);
						return result.answer;
					});
					if (answer === undefined) checkStranger(id, message);
					return answer ?? null;
				} catch (error) {
					if (error instanceof CoreError && error.code === "not-ours") return null;
					throw error;
				}
			},
			byLink: ({ id }, ctx) =>
				mark.read(
					async (tx) =>
						(
							await tx.page(
								links,
								query(Links).where((row) => eq(row.linkId, id)),
								1,
							)
						).items[0] ?? null,
					ctx,
				),
			check: async ({ thing, id, op, goneBack, taskHandler }, ctx) => {
				const result = await mark.write(async (tx) => {
					const row = await tx.get(links, { thing });
					const link = row?.link;
					if (row === undefined || row.linkId !== id || link === undefined) return null;
					const now = Date.now();
					if (link.sealedKey !== undefined && now >= row.deadline) return null;

					const timedOut = link.pending !== undefined && now >= link.pending.endsAt;
					const closing = op === "close" && !timedOut && link.ended === undefined;
					if (link.ended !== undefined || timedOut || closing) {
						const why = timedOut ? "unconfirmed" : goneBack ? "gone-back" : "closed";
						const ended = link.ended === undefined ? await endLink(tx, thing, why, closing) : row;
						if (ended?.link === undefined) throw new Error("The ending link disappeared in its transaction");
						const next = {
							...ended,
							link: { ...ended.link, callerTold: true, firstToldAt: link.firstToldAt ?? now, lastAskedAt: now },
						};
						tx.put(links, next);
						// Before closedByCaller was recorded, gone-back could only come from a close request.
						const closed =
							next.link.ended === "closed" ||
							(next.link.ended === "gone-back" && next.link.closedByCaller !== false);
						const decision =
							op === "close" && closed ? "closed" : next.link.ended === "gone-back" ? "gone_back" : "revoked";
						return { decision, row: next, retire: link.ended === undefined ? row : undefined } as const;
					}
					if (op === "invalid") return { decision: "invalid", row } as const;
					if (link.pending !== undefined && op !== "confirm") return { decision: "waiting", row } as const;

					const updated = {
						...link,
						lastAskedAt: now,
						// Registered task handlers latch expiry with the request's recorded outcome.
						expired:
							link.expired || (!taskHandler && (op === "start" || op === "input") && now >= link.expiresAt),
					};
					if (link.pending !== undefined) {
						const confirmed = {
							...updated,
							pending: undefined,
							expired: updated.expired || now >= link.expiresAt,
						};
						const next = { ...withoutOffer(row), link: confirmed, deadline: linkDeadline(confirmed) };
						tx.put(links, next);
						return { decision: "confirmed", row: next, retire: row } as const;
					}
					const next = { ...row, link: updated, deadline: linkDeadline(updated) };
					tx.put(links, next);
					const decision =
						op === "confirm"
							? "confirmed"
							: updated.expired && (op === "start" || op === "input")
								? "expired"
								: "dispatch";
					return { decision, row: next } as const;
				}, ctx);
				if (result === null) return null;
				if (result.row.link?.ended !== undefined) linkEnded(thing);
				if (result.retire !== undefined) await retire(await ctx.get(Secrets, {}), result.retire, ctx);
				return { decision: result.decision, row: result.row };
			},
			sweep: async (ctx) => {
				const now = Date.now();
				for (;;) {
					const expired = await mark.write(
						async (tx) => {
							const row = (
								await tx.page(
									links,
									query(Links)
										.where((each) => lte(each.deadline, now))
										.orderBy((each) => each.deadline, "asc"),
									1,
								)
							).items[0];
							if (row === undefined) return undefined;
							const { thing, link } = row;
							if (link === undefined) tx.put(links, withoutOffer(row));
							else if (row.linkId === NO_ID) {
								// Check again on the next sweep, after giving the lane a chance to record the stop.
								if (await tasks.stopsPending(tx, thing)) tx.put(links, { ...row, deadline: now + 1 });
								else forget(tx, thing);
							} else if (link.sealedKey !== undefined) forget(tx, thing);
							else if (link.pending !== undefined) await endLink(tx, thing, "unconfirmed");
							else {
								latchExpiry(tx, row, link, now);
							}
							return row;
						},
						ctx,
						(row) => row !== undefined,
					);
					if (expired === undefined) return null;
					if (expired.link?.pending !== undefined || expired.link?.sealedKey !== undefined)
						linkEnded(expired.thing);
					await retire(await ctx.get(Secrets, {}), expired, ctx);
				}
			},
		};
	});
}

/** Unknown, expired and withdrawn offers still make one authenticated-open attempt. */
function checkStranger(id: Uint8Array, message: Static<typeof Redeem>): void {
	const secret = randomBytes(32);
	try {
		readRedemption({ id, secret }, message);
	} catch (error) {
		if (!(error instanceof CoreError && error.code === "not-ours")) throw error;
	} finally {
		secret.fill(0);
	}
}

/** Provides a routing key only while its callback runs. A vault read failure has the same admission result as a missing key. */
export async function withReceiverKey<T>(
	ctx: Ctx,
	reference: { thing: Row["thing"]; token: string; sealed?: Static<typeof SealedKey> },
	use: (key: Uint8Array, secrets: Reference<typeof Secrets>) => T | Promise<T>,
): Promise<T | undefined> {
	let opened = false;
	try {
		const secrets = await ctx.get(Secrets, {});
		const key =
			reference.sealed === undefined
				? await secrets.get({ thing: reference.thing, token: reference.token }, ctx)
				: await secrets.unseal({ sealed: reference.sealed }, ctx);
		opened = true;
		try {
			return await use(key, secrets);
		} finally {
			key.fill(0);
		}
	} catch (error) {
		if (opened || ctx.abortSignal?.aborted) throw error;
		reportWarning(`mearman.peers: cannot read vault entry for incoming link ${reference.thing}`, ctx);
		return undefined;
	}
}
