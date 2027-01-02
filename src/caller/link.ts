import { setTimeout as wait } from "node:timers/promises";
import type { Ctx, PiRoamPrincipal, ThingId } from "@earendil-works/pi-roam/v1";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { nextDelay } from "../core/backoff.ts";
import { fromBase64url } from "../core/bytes.ts";
import { type Result, send } from "./client.ts";
import { OutgoingStore, requestKey } from "./store.ts";
import type { ReportRequest, TaskRequest } from "./tasks.ts";

type Context = Ctx<PiRoamPrincipal>;
type Serial = <T>(operation: () => Promise<T>) => Promise<T>;
type Request = TaskRequest | ReportRequest;

const REQUEST_MS = 20_000;
const REPORTS_MS = 40_000;

function storeReply(result: Result<Request["op"]>) {
	return result.kind === "unreachable"
		? { failure: result.failure }
		: { address: result.address, answer: result.answer };
}

/** A different signal after each commit that may give either loop work. */
export class TaskWake {
	#change = new AbortController();
	readonly #sendingInputs = new Map<string, AbortController>();

	get signal(): AbortSignal {
		return this.#change.signal;
	}

	notify(): void {
		this.#change.abort();
		this.#change = new AbortController();
	}

	/** A stop prevents an unfinished input attempt from continuing to another address. */
	stop(task: string): void {
		this.#sendingInputs.get(task)?.abort();
	}

	sendingInput(task: string): AbortController {
		const controller = new AbortController();
		this.#sendingInputs.set(task, controller);
		return controller;
	}

	finishedInput(task: string): void {
		this.#sendingInputs.delete(task);
	}
}

async function pause(wake: AbortSignal, signal: AbortSignal, delay: number): Promise<void> {
	const interrupted = AbortSignal.any([wake, signal]);
	if (interrupted.aborted) return;
	if (delay === Infinity) {
		await new Promise<void>((resolve) => interrupted.addEventListener("abort", () => resolve(), { once: true }));
		return;
	}
	try {
		await wait(delay, undefined, { signal: interrupted });
	} catch (error) {
		if (!interrupted.aborted) throw error;
	}
}

type Retry = { request: string; attempts: number; at: number };

/** Runs the two independent lanes for a formed link. The sender can have one request in flight per task. */
export async function runTaskLink(
	key: { thing: ThingId; run: string },
	ctx: Context,
	wake: TaskWake,
	controller: AbortController,
	serial: Serial,
): Promise<void> {
	const store = await ctx.get(OutgoingStore, {});
	const secrets = await ctx.get(Secrets, {});
	const signal =
		ctx.abortSignal === undefined ? controller.signal : AbortSignal.any([ctx.abortSignal, controller.signal]);

	// Hand the network promise out of the serial line. A stop either precedes preparation or finds the request already dispatched.
	function dispatch<R extends Request>(prepare: () => Promise<R | null>, ms: number) {
		return serial(async () => {
			if (signal.aborted) return null;
			const link = await store.read({ thing: key.thing }, ctx);
			if (link?.run !== key.run || link.progress.step !== "formed") return null;
			const { progress } = link;
			const secret = await secrets.get({ thing: key.thing, token: progress.token }, ctx);
			let released = false;
			try {
				const request = await prepare();
				if (request === null || signal.aborted) return null;
				const input =
					request.op === "start" || request.op === "input" ? wake.sendingInput(request.task) : undefined;
				const result = send(
					{
						key: secret,
						link: fromBase64url(progress.link, 16),
						addresses: progress.terms.addresses,
						lastAddress: progress.lastAddress,
						version: progress.version,
					},
					request,
					{
						signal: input === undefined ? signal : AbortSignal.any([signal, input.signal]),
						deadline: Date.now() + ms,
					},
				);
				released = true;
				return {
					request,
					input,
					result: result.finally(() => {
						if (request.op === "start" || request.op === "input") wake.finishedInput(request.task);
						secret.fill(0);
					}),
				};
			} finally {
				if (!released) secret.fill(0);
			}
		});
	}

	const active = new Map<string, Promise<void>>();
	const retries = new Map<string, Retry>();
	let senderError: { error: unknown } | undefined;

	async function attempt(task: string, lastAnswerAt: number): Promise<void> {
		const sent = await dispatch(() => store.prepareTask({ ...key, task }, ctx), REQUEST_MS);
		if (sent === null) return;
		const { request } = sent;
		const result = await sent.result;
		if (signal.aborted || sent.input?.signal.aborted) return;
		const retry = await serial(() => store.taskReply({ ...key, request, reply: storeReply(result) }, ctx));
		if (!retry) {
			retries.delete(task);
			return;
		}
		const previous = retries.get(task);
		const identity = requestKey(request);
		const attempts = previous?.request === identity ? previous.attempts + 1 : 0;
		const now = Date.now();
		const since = result.kind === "unreachable" ? now - lastAnswerAt : 0;
		retries.set(task, { request: identity, attempts, at: now + nextDelay(attempts, since, Math.random()) });
	}

	async function sender(): Promise<void> {
		try {
			while (!signal.aborted) {
				const changed = wake.signal;
				const work = await store.work(key, ctx);
				if (work === null || signal.aborted) return;
				if (senderError !== undefined) throw senderError.error;
				const pending = new Set(work.send.map(({ task }) => task));
				for (const task of retries.keys()) if (!pending.has(task)) retries.delete(task);
				let delay = Infinity;
				for (const request of work.send) {
					const { task } = request;
					if (active.has(task)) continue;
					const retry = retries.get(task);
					const left = retry?.request === requestKey(request) ? retry.at - Date.now() : 0;
					if (left > 0) {
						delay = Math.min(delay, left);
						continue;
					}
					active.set(
						task,
						attempt(task, work.lastAnswerAt)
							.catch((error: unknown) => {
								senderError = { error };
							})
							.finally(() => {
								active.delete(task);
								wake.notify();
							}),
					);
				}
				await pause(changed, signal, delay);
			}
		} finally {
			controller.abort();
			await Promise.all(active.values());
		}
	}

	async function follower(): Promise<void> {
		let attempts = 0;
		let retryAt = 0;
		while (!signal.aborted) {
			const changed = wake.signal;
			const work = await store.work(key, ctx);
			if (work === null || signal.aborted) return;
			if (work.follow === undefined) {
				attempts = 0;
				retryAt = 0;
				await pause(changed, signal, Infinity);
				continue;
			}
			const left = retryAt - Date.now();
			if (left > 0) {
				await pause(changed, signal, left);
				continue;
			}
			const sent = await dispatch(async () => (await store.work(key, ctx))?.follow ?? null, REPORTS_MS);
			if (sent === null) continue;
			const result = await sent.result;
			if (signal.aborted) return;
			const retry = await serial(() => store.reportReply({ ...key, reply: storeReply(result) }, ctx));
			wake.notify();
			const now = Date.now();
			const since = result.kind === "unreachable" ? now - work.lastAnswerAt : 0;
			retryAt = retry ? now + nextDelay(attempts++, since, Math.random()) : 0;
			if (!retry) attempts = 0;
		}
	}

	const loops = [sender(), follower().finally(() => controller.abort())];
	try {
		await Promise.all(loops);
	} catch (error) {
		if (!signal.aborted || !ctx.abortSignal?.aborted) throw error;
	} finally {
		await Promise.allSettled(loops);
	}
}
