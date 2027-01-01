// Links to other servers on the server facet. Formation and closing are backed by the caller store.

import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { OutgoingKind, TASK_PAGE_SIZE } from "../contract.ts";
import { actor, claimedAsker } from "./act.ts";
import { CallerLinks, readCode } from "./redeem.ts";
import { newRecord, OutgoingStore, serveOutgoingStore } from "./store.ts";

/** Registers the outgoing link kind on `host`. */
export function serveOutgoingKind(host: FacetHost<PiRoamPrincipal>): void {
	const links = new CallerLinks();
	serveOutgoingStore(
		host,
		(args, ctx) => links.resume(args, ctx),
		(ctx) => links.recover(ctx),
	);
	thingServer(host, OutgoingKind, {
		making: async ({ thing, workspace }, ctx) => {
			await (await ctx.get(OutgoingStore, {})).write({ row: newRecord(thing, workspace), start: false }, ctx);
		},
		deleted: (thing, ctx) => links.remove(thing, ctx),
		implement: ({ thing, workspace, self, caller, granted }) => {
			const store = self.get(OutgoingStore, {});
			const runtime = self.registry(ServerRuntime);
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
				redeem: ({ code }, ctx) => links.redeem(thing, workspace, code, runtime.value.machine.hostname, ctx),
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
}
