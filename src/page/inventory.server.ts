// The owner-only inventory follows the two stores without reading task records.

import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { OutgoingStore } from "../caller/store.ts";
import { LinkInventoryKind } from "../contract.ts";
import { IncomingStore } from "../receiver/store.ts";

/** Serves the one link inventory seeded in Pi. */
export function serveLinkInventory(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, LinkInventoryKind, {
		implement: ({ self }) => {
			const incoming = self.get(IncomingStore, {});
			const outgoing = self.get(OutgoingStore, {});
			return {
				incoming: () => self.list("incoming", [[incoming.inventory.all, {}]]).value,
				outgoing: () => self.list("outgoing", [[outgoing.inventory.all, {}]]).value,
			};
		},
	});
}
