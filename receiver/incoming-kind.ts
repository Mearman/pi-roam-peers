// Links into this server on the server facet. Nothing is stored: every link is new and every change is refused.

import { constant, type FacetHost, invalid, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { IncomingKind } from "../contract.ts";
import { NOT_BUILT } from "../messages.ts";

const notBuilt = (): never => {
	throw invalid("args", NOT_BUILT);
};

/** Registers the incoming link kind on `host`. */
export function serveIncomingKind(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, IncomingKind, {
		implement: () => ({
			link: () => constant({ state: "new" }),
			tasks: () => constant([]),
			offer: notBuilt,
			withdraw: notBuilt,
			setLimits: notBuilt,
			setExpiry: notBuilt,
			revoke: notBuilt,
		}),
	});
}
