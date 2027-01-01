import type { ContactFailure } from "../contract.ts";
import { parseAddress } from "../core/address.ts";
import { CoreError } from "../core/error.ts";
import { MESSAGE_MAX_BYTES } from "../core/limits.ts";
import { finishRedemption, type RedemptionState } from "../core/pairing.ts";
import { openAnswer, sealRequest } from "../core/seal.ts";
import { type Answer, type Request, readAnswer, readUnsupportedVersion, VERSION } from "../core/wire.ts";

const ROUTE = "/x/mearman.peers/v1";

interface Routes {
	addresses: readonly string[];
	lastAddress?: string | undefined;
}

/** The addressing and key for one formed link. */
export interface CallLink extends Routes {
	version?: number | undefined;
	link: Uint8Array;
	key: Uint8Array;
}

export interface SendOptions {
	/** The local deadline in milliseconds since 1970, shared by the address attempts. */
	deadline: number;
	signal?: AbortSignal | undefined;
}

type Reached<T> = { kind: "answer"; answer: T; address: string };
type Unreachable = { kind: "unreachable"; failure: ContactFailure };

/** The outcome of asking over a link, with authentication required for answers and refusals. */
export type Result<Op extends Request["op"]> =
	| Reached<Extract<Answer<Op>, { ok: true }>>
	| { kind: "refused"; answer: Extract<Answer<Op>, { ok: false }>; address: string }
	| Unreachable;

async function readBody(body: ReadableStream<Uint8Array>): Promise<unknown> {
	const reader = body.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	let bytes = 0;
	let text = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > MESSAGE_MAX_BYTES) throw new CoreError("bad-message");
			text += decoder.decode(value, { stream: true });
		}
		return JSON.parse(text + decoder.decode());
	} finally {
		reader.releaseLock();
	}
}

function failureFor(value: unknown): ContactFailure {
	try {
		return { reason: "other-version", versions: readUnsupportedVersion(value).versions };
	} catch (error) {
		if (!(error instanceof CoreError)) throw error;
		return { reason: "not-this-server" };
	}
}

function prefer(previous: ContactFailure, next: ContactFailure): ContactFailure {
	if (previous.reason === "other-version" || next.reason === "no-connection") return previous;
	return next;
}

async function exchange<T>(
	routes: Routes,
	message: object,
	options: SendOptions,
	open: (value: unknown) => T,
	serverWait = 0,
): Promise<Reached<T> | Unreachable> {
	const addresses = [...new Set(routes.addresses.map((address) => parseAddress(address).origin))];
	const preferred = addresses.indexOf(routes.lastAddress ?? "");
	if (preferred > 0) addresses.unshift(...addresses.splice(preferred, 1));
	const body = JSON.stringify(message);
	let failure: ContactFailure = { reason: "no-connection" };
	for (const [index, address] of addresses.entries()) {
		const remaining = options.deadline - Date.now();
		if (remaining <= 0 || options.signal?.aborted) break;
		const connection = new AbortController();
		// Divide the time available for reaching an origin without charging its long poll against that share.
		const service = Math.min(remaining, serverWait);
		const limit = AbortSignal.timeout(Math.ceil(service + (remaining - service) / (addresses.length - index)));
		const signals = [connection.signal, limit];
		if (options.signal !== undefined) signals.push(options.signal);
		try {
			const response = await fetch(address + ROUTE, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body,
				redirect: "error",
				credentials: "omit",
				signal: AbortSignal.any(signals),
			});
			if (response.status !== 200 || response.body === null) {
				failure = prefer(failure, { reason: "not-this-server" });
				continue;
			}
			let value: unknown;
			try {
				value = await readBody(response.body);
			} catch {
				if (!limit.aborted && !options.signal?.aborted) failure = prefer(failure, { reason: "not-this-server" });
				continue;
			}
			try {
				return { kind: "answer", answer: open(value), address };
			} catch (error) {
				if (!(error instanceof CoreError)) throw error;
				failure = prefer(failure, failureFor(value));
			}
		} catch (error) {
			// Fetch reports a redirect, a connection failure and cancellation without a usable response.
			if (!(error instanceof TypeError) && !limit.aborted && !options.signal?.aborted) throw error;
		} finally {
			connection.abort();
		}
	}
	return { kind: "unreachable", failure };
}

/** Sends one request to the accepted origins. An answer must open for this link and request and satisfy its schema. */
export function send<R extends Request>(link: CallLink, request: R, options: SendOptions): Promise<Result<R["op"]>>;
export async function send(link: CallLink, request: Request, options: SendOptions): Promise<Result<Request["op"]>> {
	if (link.version !== undefined && link.version !== VERSION) throw new CoreError("bad-message");
	const { message, salt } = sealRequest(link.key, link.link, request);
	const result = await exchange(
		link,
		message,
		options,
		(value) => readAnswer(request.op, openAnswer(link.key, link.link, salt, value)),
		request.op === "reports" ? request.wait : 0,
	);
	if (result.kind === "unreachable") return result;
	const { address, answer } = result;
	if (answer.ok) return { kind: "answer", address, answer };
	return { kind: "refused", address, answer };
}

/** Sends the exact recorded redemption, accepting only the receiver's proof for that redemption. */
export function sendRedemption(
	routes: Routes,
	state: RedemptionState,
	options: SendOptions,
): Promise<Reached<ReturnType<typeof finishRedemption>> | Unreachable> {
	return exchange(routes, state.message, options, (value) => finishRedemption(state, value));
}
