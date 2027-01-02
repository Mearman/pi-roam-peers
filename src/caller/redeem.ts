import { randomUUID } from "node:crypto";
import {
	type Ctx,
	invalid,
	type PiRoamPrincipal,
	sleep,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { type Sealed, Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { compile, lit, obj, str } from "@earendil-works/pi-schema";
import type { Asked, ContactFailure, OfferPreview, Terms } from "../contract.ts";
import { parseAddress } from "../core/address.ts";
import { nextDelay } from "../core/backoff.ts";
import { fromBase64url, randomBytes, toBase64url } from "../core/bytes.ts";
import { decodeCode, type Offer } from "../core/code.ts";
import { CoreError } from "../core/error.ts";
import { MAX_ADDRESSES, NameSchema } from "../core/limits.ts";
import { beginRedemption, type RedemptionState } from "../core/pairing.ts";
import { type Request, VERSION, VERSIONS } from "../core/wire.ts";
import type { Actor } from "./act.ts";
import { type CallLink, send, sendRedemption } from "./client.ts";
import { runTaskLink, TaskWake } from "./link.ts";
import { answered, type End, type LinkRecord, linkFields, newRecord, OutgoingStore, type Progress } from "./store.ts";
import type { TaskRequest } from "./tasks.ts";

type CtxHere = Ctx<PiRoamPrincipal>;
type Linked = Extract<Progress, { step: "key-stored" | "confirm-pending" | "formed" | "closing" }>;
type Redeeming = Extract<Progress, { step: "redeeming" }>;

const MINUTE_MS = 60_000;
const REDEEM_MS = 20 * MINUTE_MS;
const REMOVED_MS = 30 * 24 * 60 * MINUTE_MS;
const MAX_TIMER_MS = 2 ** 31 - 1;
const REQUEST_MS = 20_000;
const NO_CONNECTION = { reason: "no-connection" } as const;
const Claim = compile(NameSchema);
const StoredRedemption = compile(
	obj({
		secret: str(),
		privateKey: str(),
		receiverKey: str(),
		message: obj({ v: lit(VERSION), offer: str(), salt: str(), box: str() }),
	}),
);

function offerCode(code: string): Offer {
	try {
		return decodeCode(code);
	} catch (error) {
		if (!(error instanceof CoreError)) throw error;
		throw invalid("args", error.message);
	}
}

function termsOf(offer: Offer): Terms {
	return {
		claimedName: offer.receiver,
		addresses: offer.addresses.map(({ origin }) => origin),
		limits: offer.limits,
		lifeDays: offer.lifeDays,
	};
}

/** The terms of an offer. Decoding does not contact either server or keep the code. */
export function readCode(code: string): OfferPreview {
	const offer = offerCode(code);
	offer.secret.fill(0);
	return { ...termsOf(offer), codeExpiresAt: offer.codeExpiresAt };
}

function redemptionFrom(bytes: Uint8Array): RedemptionState {
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		throw new CoreError("bad-message");
	}
	if (!StoredRedemption.check(parsed)) throw new CoreError("bad-message");
	return parsed;
}

function tokensOf(progress: Progress): string[] {
	if ("token" in progress) return [progress.token];
	if (progress.step === "closing" && "token" in progress.key) return [progress.key.token];
	return [];
}

type Prepared = {
	row: LinkRecord;
	progress: Redeeming | Extract<Linked, { step: "confirm-pending" | "closing" | "formed" }>;
	signal: AbortSignal;
	deadline: number;
};

/** Serialises the durable transitions for each link. Network attempts run outside the line. */
export class CallerLinks {
	readonly #lines = new Map<ThingId, Promise<void>>();
	readonly #attempts = new Map<ThingId, AbortController>();
	readonly #taskWakes = new Map<ThingId, TaskWake>();

	async #serial<T>(thing: ThingId, fn: () => Promise<T>): Promise<T> {
		const previous = this.#lines.get(thing);
		const answer = (previous ?? Promise.resolve()).then(fn);
		const done = answer.then(
			() => {},
			() => {},
		);
		this.#lines.set(thing, done);
		try {
			return await answer;
		} finally {
			if (this.#lines.get(thing) === done) this.#lines.delete(thing);
		}
	}

	async #read(thing: ThingId, ctx: CtxHere): Promise<LinkRecord | null> {
		return (await ctx.get(OutgoingStore, {})).read({ thing }, ctx);
	}

	async #write(row: LinkRecord, ctx: CtxHere, start = false): Promise<void> {
		await (await ctx.get(OutgoingStore, {})).write({ row, start }, ctx);
	}

	/** Records an ask and wakes the sender and follower after the commit. */
	async ask(thing: ThingId, request: TaskRequest, actor: Actor, ctx: CtxHere): Promise<Asked> {
		return this.#serial(thing, async () => {
			const store = await ctx.get(OutgoingStore, {});
			const asked = await store.ask({ thing, request, actor }, ctx);
			const wake = this.#taskWakes.get(thing);
			if (request.op === "stop") wake?.stop(request.task);
			wake?.notify();
			return asked;
		});
	}

	async #start(row: LinkRecord, progress: Progress, ctx: CtxHere): Promise<void> {
		await this.#write({ ...row, progress, run: randomUUID() }, ctx, true);
		this.#attempts.get(row.thing)?.abort();
	}

	async #end(row: LinkRecord, end: End, ctx: CtxHere): Promise<void> {
		const store = await ctx.get(OutgoingStore, {});
		if (await store.endLink({ thing: row.thing, expectedRun: row.run, end }, ctx)) {
			this.#attempts.get(row.thing)?.abort();
		}
	}

	async #clean(row: LinkRecord, ctx: CtxHere): Promise<void> {
		const secrets = await ctx.get(Secrets, {});
		await secrets.keepOnly({ thing: row.thing, tokens: tokensOf(row.progress) }, ctx);
	}

	/** Rebuilds retry work from the rows and removes tokens orphaned between the vault write and the row commit. */
	async recover(ctx: CtxHere): Promise<void> {
		const store = await ctx.get(OutgoingStore, {});
		for (const { thing } of await store.all({}, ctx)) {
			await this.#serial(thing, async () => {
				const current = await store.read({ thing }, ctx);
				if (current === null || current.run === undefined) return;
				const { progress } = current;
				const { step } = progress;
				if (
					"version" in progress &&
					step !== "closed" &&
					step !== "revoked" &&
					!VERSIONS.includes(progress.version)
				) {
					await this.#end(current, { kind: "close", why: "version" }, ctx);
					return;
				}
				if (!("forgetAt" in progress && progress.forgetAt !== undefined)) {
					const things = await ctx.get(Things, {});
					if ((await things.kindOf({ thing }, ctx)) === null) {
						await this.#remove(current, ctx);
						return;
					}
					await this.#clean(current, ctx);
				}
				if (
					step === "redeeming" ||
					step === "key-stored" ||
					step === "confirm-pending" ||
					step === "closing" ||
					step === "formed" ||
					("forgetAt" in progress && progress.forgetAt !== undefined)
				) {
					await this.#write(current, ctx, true);
				}
			});
		}
	}

	/** Records a redemption and its exact request before the job may touch the network. */
	async redeem(
		thing: ThingId,
		place: WorkspaceId,
		{ code, address, replaceLast }: { code: string; address?: string | undefined; replaceLast?: boolean | undefined },
		hostname: string,
		ctx: CtxHere,
	): Promise<null> {
		const enteredAt = Date.now();
		const offer = offerCode(code);
		const terms = termsOf(offer);
		let state: RedemptionState;
		try {
			if (address !== undefined) {
				const origin = parseAddress(address).origin;
				if (!terms.addresses.includes(origin)) {
					if (terms.addresses.length === MAX_ADDRESSES) {
						if (replaceLast !== true) throw invalid("args", "The offer already has eight addresses.");
						terms.addresses.pop();
					}
					terms.addresses.push(origin);
				}
			}
			state = beginRedemption(offer, randomBytes, Claim.check(hostname) ? hostname : "Pi").state;
		} catch (error) {
			if (!(error instanceof CoreError)) throw error;
			throw invalid("args", error.message);
		} finally {
			offer.secret.fill(0);
		}
		return this.#serial(thing, async () => {
			const existing = await this.#read(thing, ctx);
			const row = existing ?? newRecord(thing, place);
			if (row.progress.step !== "new" && row.progress.step !== "failed") {
				throw invalid("args", "This link already has a redemption.");
			}
			// Even a crash before the first token is recorded leaves a row whose vault can be swept.
			if (row.run === undefined) await this.#write({ ...row, run: randomUUID() }, ctx);
			const secrets = await ctx.get(Secrets, {});
			const value = new TextEncoder().encode(JSON.stringify(state));
			try {
				const token = await secrets.put({ thing, value }, ctx);
				await this.#start(row, { step: "redeeming", token, enteredAt, terms }, ctx);
			} finally {
				value.fill(0);
			}
			return null;
		});
	}

	/** Replaces the accepted origins in the order supplied by the administrator. */
	async setAddresses(thing: ThingId, input: string[], ctx: CtxHere): Promise<null> {
		let addresses: string[];
		try {
			addresses = [...new Set(input.map((address) => parseAddress(address).origin))];
		} catch (error) {
			if (!(error instanceof CoreError)) throw error;
			throw invalid("args", error.message);
		}
		return this.#serial(thing, async () => {
			const row = await this.#read(thing, ctx);
			if (row === null || row.progress.step === "new") throw invalid("args", "Enter a code first.");
			const progress = { ...row.progress, terms: { ...row.progress.terms, addresses } };
			await this.#start(row, progress, ctx);
			return null;
		});
	}

	/** Changes the place's switch for agents independently of forming and closing. */
	async setAgentsMayUse(thing: ThingId, place: WorkspaceId, allowed: boolean, ctx: CtxHere): Promise<null> {
		return this.#serial(thing, async () => {
			const row = (await this.#read(thing, ctx)) ?? newRecord(thing, place);
			await this.#write({ ...row, agentsMayUse: allowed }, ctx);
			return null;
		});
	}

	/** Starts a close, or ends a forming whose redemption has not been answered yet. */
	async close(thing: ThingId, ctx: CtxHere): Promise<null> {
		return this.#serial(thing, async () => {
			const row = await this.#read(thing, ctx);
			if (row === null || row.progress.step === "new") throw invalid("args", "Enter a code first.");
			await this.#end(row, { kind: "close", why: "administrator" }, ctx);
			return null;
		});
	}

	/** Records the administrator's decision to stop asking for an answer to a close. */
	async giveUp(thing: ThingId, ctx: CtxHere): Promise<null> {
		return this.#serial(thing, async () => {
			const row = await this.#read(thing, ctx);
			if (row?.progress.step !== "closing") throw invalid("args", "This link is not closing.");
			await this.#end(row, { kind: "give-up" }, ctx);
			return null;
		});
	}

	/** Called before Pi retires the deleted thing's vault entries. */
	async remove(thing: ThingId, ctx: CtxHere): Promise<void> {
		await this.#serial(thing, async () => {
			const row = await this.#read(thing, ctx);
			if (row !== null) await this.#remove(row, ctx);
		});
	}

	async #remove(row: LinkRecord, ctx: CtxHere): Promise<void> {
		const { progress, thing } = row;
		if ("forgetAt" in progress && progress.forgetAt !== undefined) return;
		let sealed: Sealed | undefined;
		if (progress.step === "confirm-pending" || progress.step === "formed" || progress.step === "closing") {
			const custody = progress.step === "closing" ? progress.key : { token: progress.token };
			if (!("token" in custody)) throw new Error("A removed link must have a retention deadline.");
			const secrets = await ctx.get(Secrets, {});
			sealed = await withSecret(
				secrets,
				{ thing, token: custody.token },
				(value) => secrets.seal({ value }, ctx),
				ctx,
			);
		}
		await this.#end(row, { kind: "removed", sealed, forgetAt: Date.now() + REMOVED_MS }, ctx);
	}

	async #prepare(
		thing: ThingId,
		run: string,
		controller: AbortController,
		ctx: CtxHere,
	): Promise<Prepared | number | null | undefined> {
		const row = await this.#read(thing, ctx);
		if (row?.run !== run) return;
		let { progress } = row;
		const forgetAt = "forgetAt" in progress ? progress.forgetAt : undefined;
		if (forgetAt !== undefined) {
			const remaining = forgetAt - Date.now();
			if (remaining <= 0) {
				await this.#end(row, { kind: "forget" }, ctx);
				return;
			}
			if (progress.step !== "closing") return Math.min(remaining, MAX_TIMER_MS);
		} else {
			const things = await ctx.get(Things, {});
			const place = await things.archivedOf({ workspaces: [row.place] }, ctx);
			if (place.length === 0 || (await things.kindOf({ thing }, ctx)) === null) {
				await this.#remove(row, ctx);
				return;
			}
		}
		if (progress.step === "key-stored") {
			// Erase the redemption before confirming, then record that confirm may be sent in its own commit.
			await this.#clean(row, ctx);
			progress = { ...progress, step: "confirm-pending" };
			const store = await ctx.get(OutgoingStore, {});
			if (!(await store.markConfirmPending({ ...row, progress }, ctx))) return null;
		}
		const now = Date.now();
		if (progress.step === "redeeming" && now >= progress.enteredAt + REDEEM_MS) {
			const failed = {
				...row,
				progress: { step: "failed", terms: progress.terms, failure: progress.failure ?? NO_CONNECTION },
			} satisfies LinkRecord;
			await this.#write(failed, ctx);
			await this.#clean(failed, ctx);
			return;
		}
		if (
			progress.step !== "redeeming" &&
			progress.step !== "confirm-pending" &&
			progress.step !== "closing" &&
			progress.step !== "formed"
		) {
			await this.#clean(row, ctx);
			return;
		}
		const expires =
			progress.step === "redeeming"
				? progress.enteredAt + REDEEM_MS
				: progress.step === "closing"
					? progress.forgetAt
					: undefined;
		const deadline = Math.min(now + REQUEST_MS, expires ?? Infinity);
		this.#attempts.set(thing, controller);
		const signal =
			ctx.abortSignal === undefined ? controller.signal : AbortSignal.any([ctx.abortSignal, controller.signal]);
		return { row, progress, signal, deadline };
	}

	async #recordRedemption(prepared: Prepared, progress: Redeeming, ctx: CtxHere): Promise<boolean> {
		const { thing, run } = prepared.row;
		const secrets = await ctx.get(Secrets, {});
		const result = await withSecret(
			secrets,
			{ thing, token: progress.token },
			(bytes) => sendRedemption({ addresses: progress.terms.addresses }, redemptionFrom(bytes), prepared),
			ctx,
		);
		try {
			return await this.#serial(thing, async () => {
				const row = await this.#read(thing, ctx);
				if (row === null || row.run !== run || prepared.signal.aborted) return false;
				if (result.kind === "unreachable") {
					await this.#failure(row, progress, result.failure, ctx);
					return false;
				}
				const { linkKey, link, receiver, version, limits, expiresAt, revision, versions } = result.answer;
				const token = await secrets.put({ thing, value: linkKey }, ctx);
				await this.#write(
					{
						...row,
						progress: {
							step: "key-stored",
							token,
							link: toBase64url(link),
							version,
							terms: { ...progress.terms, claimedName: receiver },
							remoteTerms: { limits, expiresAt, revision, versions },
							lastAddress: result.address,
							lastAnswerAt: Date.now(),
						},
					},
					ctx,
				);
				return true;
			});
		} finally {
			if (result.kind === "answer") result.answer.linkKey.fill(0);
		}
	}

	async #failure(row: LinkRecord, progress: Redeeming | Linked, failure: ContactFailure, ctx: CtxHere): Promise<void> {
		await this.#write({ ...row, badPage: undefined, progress: { ...progress, failure } }, ctx);
	}

	async #call(
		prepared: Prepared,
		progress: Extract<Linked, { step: "confirm-pending" | "closing" }>,
		ctx: CtxHere,
	): Promise<void> {
		const { thing, run } = prepared.row;
		const secrets = await ctx.get(Secrets, {});
		const request: Request =
			progress.step === "closing"
				? { op: "close", reason: progress.why === "gone-back" ? "gone_back" : undefined }
				: { op: "confirm" };
		const ask = (key: Uint8Array) => {
			const link: CallLink = {
				key,
				link: fromBase64url(progress.link, 16),
				addresses: progress.terms.addresses,
				lastAddress: progress.lastAddress,
				version: progress.version,
			};
			return send(link, request, prepared);
		};
		const custody = progress.step === "closing" ? progress.key : { token: progress.token };
		const result =
			"token" in custody
				? await withSecret(secrets, { thing, token: custody.token }, ask, ctx)
				: await this.#withSealed(custody.sealed, ask, ctx);
		await this.#serial(thing, async () => {
			const row = await this.#read(thing, ctx);
			if (row === null || row.run !== run || prepared.signal.aborted) return;
			if (result.kind === "unreachable") {
				await this.#failure(row, progress, result.failure, ctx);
				return;
			}
			const fields = {
				...linkFields(progress),
				...answered(progress, result.answer.terms, result.address, Date.now()),
			};
			if (result.kind === "refused" && result.answer.code === "revoked") {
				await this.#end(row, { kind: "revoked", answer: fields }, ctx);
			} else if (result.kind === "refused" && result.answer.code === "gone_back" && progress.step !== "closing") {
				await this.#end(row, { kind: "close", why: "gone-back" }, ctx);
			} else if (progress.step === "closing" && (result.kind === "answer" || result.answer.code === "gone_back")) {
				await this.#end(row, { kind: "confirmed", answer: fields }, ctx);
			} else {
				const updated: Progress =
					progress.step === "confirm-pending" && result.kind === "answer"
						? { ...fields, step: "formed", token: progress.token }
						: { ...progress, ...fields };
				await this.#write({ ...row, progress: updated }, ctx);
			}
		});
	}

	async #withSealed<T>(sealed: Sealed, use: (key: Uint8Array) => Promise<T>, ctx: CtxHere): Promise<T> {
		const key = await (await ctx.get(Secrets, {})).unseal({ sealed }, ctx);
		try {
			return await use(key);
		} finally {
			key.fill(0);
		}
	}

	async #tasks(thing: ThingId, run: string, controller: AbortController, ctx: CtxHere): Promise<void> {
		const wake = new TaskWake();
		this.#taskWakes.set(thing, wake);
		try {
			await runTaskLink({ thing, run }, ctx, wake, controller, (operation) => this.#serial(thing, operation));
		} finally {
			if (this.#taskWakes.get(thing) === wake) this.#taskWakes.delete(thing);
		}
	}

	/** Runs the link's retry work while its durable run is current. */
	async resume({ thing, run }: { thing: ThingId; run: string }, ctx: CtxHere): Promise<void> {
		let attempt = 0;
		while (!ctx.abortSignal?.aborted) {
			const controller = new AbortController();
			const prepared = await this.#serial(thing, () => this.#prepare(thing, run, controller, ctx));
			if (prepared === undefined) return;
			if (typeof prepared === "number") {
				await sleep(prepared, ctx);
				continue;
			}
			if (prepared === null) {
				await sleep(nextDelay(attempt++, 0, Math.random()), ctx);
				continue;
			}
			const { progress } = prepared;
			try {
				if (progress.step === "formed") {
					await this.#tasks(thing, run, controller, ctx);
					return;
				} else if (progress.step === "redeeming") {
					if (await this.#recordRedemption(prepared, progress, ctx)) {
						attempt = 0;
						continue;
					}
				} else {
					await this.#call(prepared, progress, ctx);
				}
			} finally {
				if (this.#attempts.get(thing) === controller) this.#attempts.delete(thing);
			}
			if (prepared.signal.aborted) return;
			const row = await this.#read(thing, ctx);
			if (row === null || row.run !== run) return;
			if (row.progress.step !== progress.step) continue;
			const now = Date.now();
			const expires =
				progress.step === "redeeming"
					? progress.enteredAt + REDEEM_MS
					: progress.step === "closing"
						? progress.forgetAt
						: undefined;
			const lastAnswer = "lastAnswerAt" in row.progress ? row.progress.lastAnswerAt : now;
			const delay = nextDelay(attempt++, now - lastAnswer, Math.random());
			await sleep(Math.max(0, Math.min(delay, (expires ?? Infinity) - now)), ctx);
		}
	}
}
