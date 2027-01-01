// Links to other servers on the server facet. Nothing is stored: every link is new and every change is refused.

import { constant, type FacetHost, invalid, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { OutgoingKind } from "../contract.ts";
import { NOT_BUILT } from "../messages.ts";

const notBuilt = (): never => {
	throw invalid("args", NOT_BUILT);
};

/** Registers the outgoing link kind on `host`. */
export function serveOutgoingKind(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, OutgoingKind, {
		implement: () => ({
			link: () => constant({ state: "new" }),
			tasks: () => constant([]),
			agentsMayUse: () => constant(true),
			readCode: notBuilt,
			redeem: notBuilt,
			setAddresses: notBuilt,
			setAgentsMayUse: notBuilt,
			close: notBuilt,
			giveUp: notBuilt,
			start: notBuilt,
			send: notBuilt,
			stop: notBuilt,
		}),
	});
}
