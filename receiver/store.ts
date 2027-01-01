// Receiver records contain vault references and the sealed redemption exchange.

import {
	arr,
	bool,
	type Context,
	type Ctx,
	eq,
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
	type Schema,
	type Static,
	str,
	ThingId,
	union,
	until,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { IncomingEnd, IncomingLink, LifeDays, Limits } from "../contract.ts";
import { fromBase64url, randomBytes, toBase64url } from "../core/bytes.ts";
import { CoreError } from "../core/error.ts";
import { answerRedemption, readRedemption, sameRedemption } from "../core/pairing.ts";
import { VERSION, VERSIONS } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import { CONFIRM_LIFETIME_MS, makeOffer, redemptionOffer } from "./offer.ts";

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
	person: PersonId,
	claimedName: str(),
	expiresAt: int(),
	revision: int(),
	expired: bool(),
	pending: opt(Pending),
	ended: opt(IncomingEnd),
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
const Row = obj({ ...Columns, ...Settings, offer: opt(Offer), link: opt(Link) });
export type IncomingRow = Static<typeof Row>;
type Row = IncomingRow;
type Link = Static<typeof Link>;
const Links = peersPlugin.table("incoming-links", {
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

const ThingField = { thing: ThingId };
const Thing = obj(ThingField);
const Ops = oneOf("confirm", "start", "input", "stop", "reports", "close");
const Decision = oneOf("confirmed", "closed", "waiting", "expired", "revoked", "gone_back", "dispatch");
const Checked = obj({ decision: Decision, row: Row });
const nullable = <S extends Schema>(schema: S) => union([schema, nul()]);

/** The receiver's local store and the only writer of incoming link records. */
export const IncomingStore = peersPlugin.local("incoming-store", {
	version: 1,
	params: {},
	members: {
		links: queries(IncomingLink, { ofThing: Thing }),
		create: method(obj({ ...ThingField, place: WorkspaceId, ...Settings })),
		remove: method(Thing),
		publish: method(
			obj({ ...ThingField, person: PersonId, receiver: str(), origins: arr(str()) }),
			obj({ code: str(), omittedAddresses: arr(str()) }),
		),
		withdraw: method(Thing),
		redeem: method(Redeem, nullable(Sealed)),
		byLink: method(obj({ id: str() }), nullable(Row)),
		check: method(obj({ ...ThingField, id: str(), op: Ops, goneBack: bool() }), nullable(Checked)),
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

function ended(row: Row, link: Link, why: Static<typeof IncomingEnd>): Row {
	return { ...withoutOffer(row), link: { ...link, pending: undefined, ended: why } };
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

export function serveIncomingStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(IncomingStore, (_params, self) => {
		const links = self.table(Links);
		let recovered: Promise<void> | undefined;

		const recover = async (ctx: Ctx): Promise<null> => {
			recovered ??= (async () => {
				let after: Row["thing"] | undefined;
				for (;;) {
					const cursor = after;
					const all = query(Links).orderBy((row) => row.thing, "asc");
					const remaining = cursor === undefined ? all : all.where((row) => gt(row.thing, cursor));
					const page = await self.tx((tx) => tx.page(links, remaining, BATCH_SIZE), ctx);
					for (const row of page.items) {
						const secrets = await ctx.get(Secrets, {});
						const tokens = [
							...(row.offer === undefined ? [] : [row.offer.secret, row.offer.privateKey]),
							...(row.link === undefined ? [] : [row.link.key]),
						];
						await secrets.keepOnly({ thing: row.thing, tokens }, ctx);
						after = row.thing;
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
			links: self.queries(
				links,
				{ map: shown, reads: ["offer", "link", "limits", "lifeDays"] },
				{
					ofThing: ({ thing }) => query(Links).where((row) => eq(row.thing, thing)),
				},
			),
			create: (row, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(links, { thing: row.thing })) === undefined) {
						tx.put(links, { ...row, offerId: NO_ID, linkId: NO_ID, deadline: NO_DEADLINE });
					}
					return null;
				}, ctx),
			remove: ({ thing }, ctx) =>
				self.tx((tx) => {
					tx.delete(links, { thing });
					return null;
				}, ctx),
			recover,
			publish: async ({ thing, person, receiver, origins }, ctx) => {
				const current = await self.tx((tx) => tx.get(links, { thing }), ctx);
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
					const previous = await self.tx(async (tx) => {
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
				const removed = await self.tx(async (tx) => {
					const row = await tx.get(links, { thing });
					if (row?.offer === undefined || row.link !== undefined) return undefined;
					tx.put(links, withoutOffer(row));
					return row;
				}, ctx);
				if (removed !== undefined) await retire(await ctx.get(Secrets, {}), removed, ctx);
				return null;
			},
			redeem: async (message, ctx) => {
				const found = await self.tx(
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
						if (pending !== undefined) {
							return self.tx(async (tx) => {
								const row = await tx.get(links, { thing });
								const retry = row?.link?.pending;
								return retry !== undefined &&
									Date.now() < retry.endsAt &&
									sameRedemption(retry.request, message)
									? retry.answer
									: null;
							}, ctx);
						}
						await recover(ctx);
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
						const result = await self.tx(async (tx) => {
							const row = await tx.get(links, { thing });
							if (row?.offerId !== message.offer) return { answer: null, kept: false };
							const prior = row.link?.pending;
							if (prior !== undefined)
								return {
									answer:
										Date.now() < prior.endsAt && sameRedemption(prior.request, message) ? prior.answer : null,
									kept: false,
								};
							if (Date.now() >= offer.endsAt) return { answer: null, kept: false };
							const linkId = toBase64url(formed.link);
							const deadline = now + CONFIRM_LIFETIME_MS;
							tx.put(links, {
								...row,
								linkId,
								deadline,
								link: {
									id: linkId,
									key,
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
				self.tx(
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
			check: async ({ thing, id, op, goneBack }, ctx) => {
				const result = await self.tx(async (tx) => {
					const row = await tx.get(links, { thing });
					const link = row?.link;
					if (row === undefined || link?.id !== id) return null;
					const now = Date.now();
					if (link.pending !== undefined && now >= link.pending.endsAt) {
						const finished = { ...link, lastAskedAt: now, callerTold: true };
						const next = ended(row, finished, "unconfirmed");
						tx.put(links, next);
						return { decision: "revoked", row: next, retire: row } as const;
					}
					if (link.ended !== undefined) {
						const next = { ...row, link: { ...link, callerTold: true, lastAskedAt: now } };
						tx.put(links, next);
						const decision =
							op === "close" && (link.ended === "closed" || link.ended === "gone-back")
								? "closed"
								: link.ended === "gone-back"
									? "gone_back"
									: "revoked";
						return { decision, row: next } as const;
					}
					if (op === "close") {
						const next = ended(
							row,
							{ ...link, lastAskedAt: now, callerTold: true },
							goneBack ? "gone-back" : "closed",
						);
						tx.put(links, next);
						return { decision: "closed", row: next, retire: row } as const;
					}
					if (link.pending !== undefined && op !== "confirm") return { decision: "waiting", row } as const;

					const updated = { ...link, lastAskedAt: now, expired: link.expired || now >= link.expiresAt };
					if (link.pending !== undefined) {
						const next = { ...withoutOffer(row), link: { ...updated, pending: undefined } };
						tx.put(links, next);
						return { decision: "confirmed", row: next, retire: row } as const;
					}
					const next = { ...row, link: updated };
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
				if (result.retire !== undefined) await retire(await ctx.get(Secrets, {}), result.retire, ctx);
				return { decision: result.decision, row: result.row };
			},
			sweep: async (ctx) => {
				for (;;) {
					const now = Date.now();
					const expired = await self.tx(async (tx) => {
						const row = (
							await tx.page(
								links,
								query(Links)
									.where((each) => lte(each.deadline, now))
									.orderBy((each) => each.deadline, "asc"),
								1,
							)
						).items[0];
						if (row !== undefined) {
							const next = row.link === undefined ? withoutOffer(row) : ended(row, row.link, "unconfirmed");
							tx.put(links, next);
						}
						return row;
					}, ctx);
					if (expired === undefined) return null;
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
	reference: { thing: Row["thing"]; token: string },
	use: (key: Uint8Array, secrets: Reference<typeof Secrets>) => T | Promise<T>,
): Promise<T | undefined> {
	let opened = false;
	try {
		const secrets = await ctx.get(Secrets, {});
		return await withSecret(
			secrets,
			reference,
			(key) => {
				opened = true;
				return use(key, secrets);
			},
			ctx,
		);
	} catch (error) {
		if (opened || ctx.abortSignal?.aborted) throw error;
		return undefined;
	}
}
