import {
	type Context,
	type Ctx,
	contribute,
	type FacetHost,
	type Host,
	isChordError,
	type PiRoamPrincipal,
	type ThingId,
	untilAborted,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { type Answer, type Request, readAnswer, type Terms } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import { type LaneHook, type OnwardWork, receiverLane } from "./lane.ts";
import { canStartHere, type serveReceiverRoute } from "./route.ts";
import { type IncomingRow, IncomingStore } from "./store.ts";

type Poll = { superseded: AbortController; changed: AbortController };
type ServerContext = Ctx;

function refusal(code: "gone_back" | "revoked", terms: Terms): Answer<"reports"> {
	return {
		ok: false,
		code,
		forNow: false,
		text: code === "gone_back" ? "A server went back to older records" : "The link was revoked",
		terms,
	};
}

/** Registers the task requests. Returns local stop and link-end hooks for the kind and store. */
export function serveReceiverRequests(
	host: FacetHost<PiRoamPrincipal>,
	route: ReturnType<typeof serveReceiverRoute>,
	hook?: LaneHook,
	onward?: (server: Host<PiRoamPrincipal>) => OnwardWork,
) {
	const polls = new Map<ThingId, Poll>();
	const ready = Promise.withResolvers<ReturnType<typeof receiverLane>>();
	const notifyReports = (thing: ThingId) => polls.get(thing)?.changed.abort();
	let live: ReturnType<typeof receiverLane> | undefined;
	contribute(host, peersPlugin.id("receiver-requests"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.onLive(async (ctx) => {
			const server = runtime.value.host;
			const lane = receiverLane(server, ctx, notifyReports, hook, onward?.(server));
			await (await ctx.get(IncomingStore, {})).recover(ctx);
			await lane.recover();
			live = lane;
			ready.resolve(lane);
			await untilAborted(ctx);
		});
	});

	async function taskRequest(
		request: Exclude<Request, { op: "confirm" | "close" | "reports" }>,
		row: IncomingRow,
		ctx: ServerContext,
	) {
		const lane = await liveLane(ctx);
		const { thing, link } = row;
		if (link === undefined) throw new Error("An incoming task request has no link");
		const access = request.op === "stop" ? "allowed" : await accessFor(row, ctx);
		const key = { thing, task: request.task };
		const incoming = await ctx.get(IncomingStore, {});
		const value =
			request.op === "stop"
				? await lane.serial(key, () => incoming.taskRequest({ thing, id: link.id, request, access }, ctx))
				: await incoming.taskRequest({ thing, id: link.id, request, access }, ctx);
		const answer = readAnswer(request.op, value);
		await hook?.(request.op, key, ctx);
		notifyReports(thing);
		lane.wake(key, request.op === "stop");
		return answer;
	}

	async function liveLane(ctx: Context) {
		if (live !== undefined) return ready.promise;
		const ended = new AbortController();
		const signal = ctx.abortSignal === undefined ? ended.signal : AbortSignal.any([ctx.abortSignal, ended.signal]);
		try {
			const stopped = untilAborted(withAbortSignal(signal, ctx)).then(() => ctx.abortSignal?.throwIfAborted());
			const started = await Promise.race([ready.promise, stopped]);
			if (started === undefined) throw new Error("The receiver did not become live");
			return started;
		} finally {
			ended.abort();
		}
	}

	for (const operation of ["start", "input", "stop"] as const) {
		route.registerRequest(operation, (request, row, _terms, ctx) => {
			if (request.op !== operation) throw new Error("Dispatch selected the wrong incoming task operation");
			return taskRequest(request, row, ctx);
		});
	}
	route.registerRequest("reports", async (request, row, terms, ctx) => {
		if (request.op !== "reports" || row.link === undefined)
			throw new Error("Dispatch selected the wrong report operation");
		await liveLane(ctx);
		const { thing, link } = row;
		const poll: Poll = { superseded: new AbortController(), changed: new AbortController() };
		polls.get(thing)?.superseded.abort();
		polls.set(thing, poll);
		const deadline = AbortSignal.timeout(request.wait);
		try {
			const incoming = await ctx.get(IncomingStore, {});
			for (;;) {
				poll.changed = new AbortController();
				const page = await incoming.reportPage({ thing, id: link.id, after: request.after }, ctx);
				if (page === null) return refusal("revoked", terms);
				if (page.state !== "active") return refusal(page.state, page.terms);
				if (poll.superseded.signal.aborted) return { ok: true, reports: [], terms: page.terms };
				if (page.reports.length > 0 || request.wait === 0 || deadline.aborted) {
					return { ok: true, reports: page.reports, terms: page.terms };
				}
				await hook?.("reports-wait", { thing, task: "" }, ctx);
				const signals = [deadline, poll.superseded.signal, poll.changed.signal];
				if (ctx.abortSignal !== undefined) signals.push(ctx.abortSignal);
				await untilAborted(withAbortSignal(AbortSignal.any(signals), ctx));
				ctx.abortSignal?.throwIfAborted();
			}
		} finally {
			if (polls.get(thing) === poll) polls.delete(thing);
		}
	});

	return {
		ended(thing: ThingId): void {
			notifyReports(thing);
			live?.endLink(thing);
		},
		async stop(key: { thing: ThingId; task: string }, ctx: Ctx): Promise<null> {
			const lane = await liveLane(ctx);
			const incoming = await ctx.get(IncomingStore, {});
			await lane.serial(key, () => incoming.taskEvent({ ...key, event: { op: "ended" } }, ctx));
			notifyReports(key.thing);
			lane.wake(key, true);
			return null;
		},
	};
}

async function accessFor(row: IncomingRow, ctx: Ctx): Promise<"allowed" | "not_allowed" | "unavailable"> {
	try {
		return (await canStartHere(row, ctx)) ? "allowed" : "not_allowed";
	} catch (error) {
		ctx.abortSignal?.throwIfAborted();
		if (isChordError(error, "forbidden") || isChordError(error, "gone")) return "not_allowed";
		if (isChordError(error, "unavailable") || isChordError(error, "not_ready")) return "unavailable";
		throw error;
	}
}
