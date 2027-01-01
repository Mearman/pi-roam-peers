import {
	allow,
	type Ctx,
	deny,
	type FacetHost,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	Server,
	type SessionId,
	type Static,
	ThingId,
	ThingsList,
	union,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { OutgoingStore } from "../caller/store.ts";
import { Id, OutgoingKind } from "../contract.ts";
import { peersPlugin } from "../plugin.ts";
import { LinkCards, TaskCards } from "./cards.ts";

/** The worker's read-only view over the outgoing links its session can see. */
export const PeerToolReads = peersPlugin.remote("tool-reads", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		links: method(obj({}), LinkCards),
		tasks: method(obj({ link: opt(ThingId) }), TaskCards),
		taskLink: method(obj({ task: Id }), union([ThingId, nul()])),
	},
});

async function readableLinks(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const list = await ctx.get(ThingsList, { workspace: session, kind: OutgoingKind.name, from: "" });
	const watched = await list.list.watch(ctx);
	try {
		return watched.value.rows.filter((row) => row.available && !row.hidden && row.ticks.includes("read"));
	} finally {
		await watched.stop();
	}
}

export function servePeerToolReads(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		PeerToolReads,
		(_params, principal) => {
			if (principal?.kind !== "worker") throw new Error("Peer tool reads need a session worker.");
			const { session } = principal;
			return {
				links: async (_args, ctx) => {
					const cards: Static<typeof LinkCards> = [];
					for (const row of await readableLinks(session, ctx)) {
						if (!row.ticks.includes("use")) continue;
						const ref = withTicks(
							await ctx.get(OutgoingKind.contract, { workspace: session, thing: row.thing }),
							"use",
						);
						if (ref === undefined || !ref.agentsMayUse.value) continue;
						const link = ref.link.value;
						cards.push({
							link: row.thing,
							name: row.name,
							state: link.state,
							reachable: "reachability" in link ? link.reachability.reason === "reachable" : null,
							...("claimedName" in link ? { claimedName: link.claimedName, limits: link.limits } : {}),
							...("expiresAt" in link && link.expiresAt !== undefined ? { expiresAt: link.expiresAt } : {}),
						});
					}
					return cards;
				},
				tasks: async ({ link }, ctx) => {
					const visible = await readableLinks(session, ctx);
					const links = visible.filter((row) => link === undefined || row.thing === link).map((row) => row.thing);
					return (await ctx.get(OutgoingStore, {})).toolTasks({ links, session }, ctx);
				},
				taskLink: async ({ task }, ctx) => {
					const links = (await readableLinks(session, ctx)).map((row) => row.thing);
					return (await ctx.get(OutgoingStore, {})).toolTaskLink({ links, task }, ctx);
				},
			};
		},
		{
			admit: (_params, principal) =>
				principal?.kind === "worker" ? allow({}) : deny("Peer tool reads need a session worker."),
		},
	);
}
