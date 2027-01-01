// Administration of links into this server.

import {
	arr,
	type Ctx,
	type FacetHost,
	invalid,
	method,
	obj,
	type PiRoamPrincipal,
	str,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { PublicAddresses, ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { IncomingKind, TASK_PAGE_SIZE } from "../contract.ts";
import { peersPlugin } from "../plugin.ts";
import { offerOrigins } from "./offer.ts";
import { IncomingStore } from "./store.ts";

const OfferSite = peersPlugin.local("offer-site", {
	version: 1,
	params: {},
	members: { addresses: method(undefined, obj({ receiver: str(), origins: arr(str()) })) },
});

/** Registers the incoming link kind on `host`. */
export function serveIncomingKind(
	host: FacetHost<PiRoamPrincipal>,
	stopTask: (key: { thing: ThingId; task: string }, ctx: Ctx) => Promise<null>,
): void {
	host.serve(OfferSite, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const addresses = self.registry(PublicAddresses);
		return {
			addresses: async () => {
				const listener = runtime.value.listening();
				if (listener === undefined) throw invalid("args", "The server is not listening");
				return { receiver: runtime.value.machine.hostname, origins: offerOrigins(addresses.value, listener.port) };
			},
		};
	});
	thingServer(host, IncomingKind, {
		making: async ({ thing, workspace, input }, ctx) => {
			await (await ctx.get(IncomingStore, {})).create({ thing, place: workspace, ...input }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(IncomingStore, {})).remove({ thing }, ctx);
		},
		implement: ({ thing, caller, self }) => {
			const store = self.get(IncomingStore, {});
			const tasks = self.list("tasks", [[store.taskViews.at, { thing }]], { first: TASK_PAGE_SIZE });
			return {
				link: () => {
					const links = self.liveQuery(store.links.ofThing, { thing }, { first: 1 });
					return self.derive([links], ([page]) => page.rows[0] ?? { state: "new" });
				},
				tasks: () => tasks.value,
				moreTasks: (ctx) => tasks.more(ctx),
				taskDetails: (request, ctx) => store.taskDetails({ thing, ...request }, ctx),
				stop: ({ task }, ctx) => stopTask({ thing, task }, ctx),
				offer: async (_args, ctx) => {
					if (caller.kind !== "person") throw invalid("args", "Only a person can make an offer");
					const site = await (await ctx.get(OfferSite, {})).addresses(ctx);
					return store.publish({ thing, person: caller.person, ...site }, ctx);
				},
				withdraw: (ctx) => store.withdraw({ thing }, ctx),
				setLimits: ({ limits }, ctx) => store.setLimits({ thing, limits }, ctx),
				setExpiry: ({ lifeDays }, ctx) => store.setExpiry({ thing, lifeDays }, ctx),
				revoke: (ctx) => store.endLink({ thing, why: "revoked" }, ctx),
			};
		},
	});
}
