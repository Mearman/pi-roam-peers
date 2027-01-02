// The public v1 route: the envelope is only for routing; an open is the admission.

import {
	type Ctx,
	callerKeyOf,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	sleep,
	until,
} from "@earendil-works/pi-roam/v1";
import { Gives, Http, type HttpRequest, type HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { randomBytes, toBase64url } from "../core/bytes.ts";
import { CoreError } from "../core/error.ts";
import { MESSAGE_MAX_BYTES } from "../core/limits.ts";
import { openRequest, readEnvelope, sealAnswer } from "../core/seal.ts";
import {
	type Answer,
	type Request,
	readAnswer,
	readRequest,
	type Terms,
	UNSUPPORTED_VERSION,
	VERSION,
	VERSIONS,
} from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import { type IncomingRow, IncomingStore, withReceiverKey } from "./store.ts";

export const RECEIVER_PATH = peersPlugin.route("v1");
const stranger: HttpResponse = { kind: "json", status: 404, value: {} };
const SWEEP_INTERVAL_MS = 1000;

type RequestHandler = (request: Request, link: IncomingRow, terms: Terms, ctx: Ctx) => Promise<Answer>;

/** Reads Pi's current permission to create the same kind of session that runs a received task. */
export async function canStartHere({ place, link }: IncomingRow, ctx: Ctx): Promise<boolean> {
	if (link === undefined) throw new Error("Task admission needs a redeemed link");
	const callerKey = callerKeyOf({ kind: "person", person: link.person });
	const gives = await ctx.get(Gives, { workspace: place, callerKey });
	const answers = await until(gives.answers, () => true, ctx);
	return answers[place]?.makes?.includes(SessionWorkspace.name) === true;
}

const refusals = {
	expired: "The link has expired",
	gone_back: "A server went back to older records",
	invalid: "The request is invalid",
	not_allowed: "The offering person cannot start a session here",
	revoked: "The link was revoked",
	unavailable: "This request is unavailable",
	waiting: "The link is waiting for confirmation",
};

function refused(code: keyof typeof refusals, terms: Terms): Answer {
	const text = refusals[code];
	if (code === "unavailable" || code === "waiting") return { ok: false, code, forNow: true, text, terms };
	return { ok: false, code, forNow: false, text, terms };
}

function open(key: Uint8Array, message: unknown): ReturnType<typeof openRequest> | undefined {
	try {
		return openRequest(key, message);
	} catch (error) {
		if (error instanceof CoreError && error.code === "not-ours") return undefined;
		throw error;
	}
}

/** Registers the public route and returns the registration point for the task operations. */
export function serveReceiverRoute(host: FacetHost<PiRoamPrincipal>) {
	const handlers = new Map<Request["op"], RequestHandler>();

	async function receive(http: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
		let message: Awaited<ReturnType<HttpRequest["json"]>>;
		try {
			message = await http.json(MESSAGE_MAX_BYTES);
		} catch {
			// Pi's body reader rejects malformed, truncated and oversized bodies before any lookup.
			return stranger;
		}
		const envelope = readEnvelope(message);
		if (envelope.kind === "malformed") return stranger;
		if (envelope.kind === "other-version") return { kind: "json", value: UNSUPPORTED_VERSION };
		const store = await ctx.get(IncomingStore, {});
		if (envelope.kind === "redemption") {
			const answer = await store.redeem(
				{
					v: VERSION,
					offer: toBase64url(envelope.offer),
					salt: toBase64url(envelope.salt),
					box: toBase64url(envelope.box),
				},
				ctx,
			);
			return answer === null ? stranger : { kind: "json", value: { ...answer } };
		}
		const id = toBase64url(envelope.link);
		const row = await store.byLink({ id }, ctx);
		const link = row?.link;
		if (row === null || link === undefined) {
			open(randomBytes(32), message);
			return stranger;
		}
		const answer = await withReceiverKey(
			ctx,
			{ thing: row.thing, token: link.key, sealed: link.sealedKey },
			async (key): Promise<HttpResponse> => {
				const opened = open(key, message);
				if (opened === undefined) return stranger;
				let request: Request | undefined;
				try {
					request = readRequest(opened.value);
				} catch (error) {
					if (!(error instanceof CoreError && error.code === "bad-message")) throw error;
				}
				const handle = request === undefined ? undefined : handlers.get(request.op);
				const checked = await store.check(
					{
						thing: row.thing,
						id,
						op: request?.op ?? "invalid",
						goneBack: request?.op === "close" && request.reason === "gone_back",
						taskHandler: handle !== undefined,
					},
					ctx,
				);
				if (checked?.row.link === undefined) return stranger;
				const { decision, row: current } = checked;
				const terms = {
					limits: current.limits,
					expiresAt: checked.row.link.expiresAt,
					revision: checked.row.link.revision,
					versions: [...VERSIONS],
				};
				let answer: Answer;
				switch (decision) {
					case "confirmed":
						answer = { ok: true, terms };
						break;
					case "closed":
						answer = { ok: true, closed: true, terms };
						break;
					case "dispatch":
					case "expired": {
						if (request === undefined) throw new Error("Dispatch requires a valid request");
						// A task handler checks its recorded outcome before applying expiry or permissions.
						if (handle !== undefined) {
							answer = await handle(request, current, terms, ctx);
						} else if (decision === "expired") {
							answer = refused("expired", terms);
						} else if (
							(request.op === "start" || request.op === "input") &&
							!(await canStartHere(current, ctx))
						) {
							answer = refused("not_allowed", terms);
						} else {
							answer = refused("unavailable", terms);
						}
						break;
					}
					default:
						answer = refused(decision, terms);
				}
				const value = sealAnswer(
					key,
					envelope.link,
					opened.salt,
					request === undefined ? answer : readAnswer(request.op, answer),
				);
				return { kind: "json", value: { ...value } };
			},
		);
		if (answer !== undefined) return answer;
		open(randomBytes(32), message);
		return stranger;
	}

	contribute(host, peersPlugin.id("receiver"), (self) => {
		// The route gives a uniform refusal until both the restore check and recovery finish.
		const routes = self.writable<{ routes: Record<string, { public: true; handler: typeof receive }> }>({
			routes: { [`POST ${RECEIVER_PATH}`]: { public: true, handler: async () => stranger } },
		});
		self.contribute(Http, routes);
		self.onLive(async (ctx) => {
			const store = await ctx.get(IncomingStore, {});
			await store.recover(ctx);
			routes.set({ routes: { [`POST ${RECEIVER_PATH}`]: { public: true, handler: receive } } });
			while (!ctx.abortSignal?.aborted) {
				await store.sweep(ctx);
				await sleep(SWEEP_INTERVAL_MS, ctx);
			}
		});
	});

	return {
		registerRequest(op: Request["op"], handler: RequestHandler): void {
			if (op === "confirm" || op === "close" || handlers.has(op)) throw new Error("Request already registered");
			handlers.set(op, handler);
		},
	};
}
