// Links to other servers on the server facet. Formation and closing are backed by the caller store.

import {
	type Ctx,
	type FacetHost,
	type Host,
	isChordError,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { OutgoingKind, TASK_PAGE_SIZE } from "../contract.ts";
import { searchPeers } from "../discovery/search.ts";
import { Sources } from "../discovery/sources.ts";
import type { OnwardWork } from "../receiver/lane.ts";
import { actor, claimedAsker } from "./act.ts";
import { CallerLinks, readCode } from "./redeem.ts";
import { newRecord, OutgoingStore, serveOutgoingStore } from "./store.ts";

/** Registers the outgoing link kind on `host`. */
export function serveOutgoingKind(
	host: FacetHost<PiRoamPrincipal>,
	ready: Promise<void>,
): (server: Host<PiRoamPrincipal>) => OnwardWork {
	const links = new CallerLinks();
	serveOutgoingStore(
		host,
		(args, ctx) => links.resume(args, ctx),
		(ctx) => links.recover(ctx),
		ready,
	);
	thingServer(host, OutgoingKind, {
		making: async ({ thing, workspace }, ctx) => {
			await (await ctx.get(OutgoingStore, {})).write({ row: newRecord(thing, workspace), start: false }, ctx);
		},
		deleted: (thing, ctx) => links.remove(thing, ctx),
		implement: ({ thing, workspace, self, caller, granted }) => {
			const store = self.get(OutgoingStore, {});
			const runtime = self.registry(ServerRuntime);
			const sources = self.registry(Sources);
			const view = self.liveQuery(store.view.at, { thing }, { first: 1 });
			const tasks = self.list("tasks", [[store.taskViews.at, { thing }]], { first: TASK_PAGE_SIZE });
			const asker = actor(caller, granted);
			return {
				link: () => self.derive([view], ([{ rows }]) => rows[0]?.link ?? { state: "new" }),
				tasks: () => tasks.value,
				moreTasks: (ctx) => tasks.more(ctx),
				taskDetails: (request, ctx) => store.taskDetails({ thing, ...request }, ctx),
				agentsMayUse: () => self.derive([view], ([{ rows }]) => rows[0]?.agentsMayUse ?? true),
				readCode: async ({ code }) => readCode(code),
				redeem: (args, ctx) => links.redeem(thing, workspace, args, runtime.value.machine.hostname, ctx),
				searchPeers: (_args, ctx) =>
					searchPeers(
						[...sources.value.values()].map(({ value }) => value),
						ctx.abortSignal,
					),
				setAddresses: ({ addresses }, ctx) => links.setAddresses(thing, addresses, ctx),
				setAgentsMayUse: ({ allowed }, ctx) => links.setAgentsMayUse(thing, workspace, allowed, ctx),
				close: (ctx) => links.close(thing, ctx),
				giveUp: (ctx) => links.giveUp(thing, ctx),
				start: (args, ctx) =>
					links.ask(thing, { ...args, op: "start", asker: claimedAsker(ctx.principal), crossed: 1 }, asker, ctx),
				send: (args, ctx) => links.ask(thing, { ...args, op: "input" }, asker, ctx),
				stop: (args, ctx) => links.ask(thing, { ...args, op: "stop" }, asker, ctx),
			};
		},
	});
	const children = async (session: SessionId, ctx: Ctx) =>
		(await ctx.get(OutgoingStore, {})).onwardChildren(session, ctx);
	return (server) => ({
		helpers: (session, ctx) =>
			server.root(async (call) => (await call.get(OutgoingStore, {})).onwardHelpers(session, call), ctx),
		open: (session, ctx) =>
			server.root(async (call) => (await children(session, call)).filter((child) => child.open).length, ctx),
		outcomes: (session, ctx) =>
			server.root(
				async (call) =>
					(await children(session, call)).map(({ thing, task, outcome }) => ({
						id: JSON.stringify([thing, task]),
						outcome: outcome === "ended" ? { left: 0 } : outcome,
					})),
				ctx,
			),
		stop: (session, ctx) =>
			server.root(async (call) => {
				for (const { thing, task, active } of await children(session, call)) {
					if (!active) continue;
					try {
						await links.ask(
							thing,
							{ op: "stop", task },
							{ key: "server", agent: false, use: false, manage: true },
							call,
						);
					} catch (error) {
						if (!isChordError(error, "invalid")) throw error;
						// Closing already requests the receiver to stop all work on the link.
						const store = await call.get(OutgoingStore, {});
						if ((await store.read({ thing }, call))?.progress.step === "formed") throw error;
					}
				}
			}, ctx),
	});
}
