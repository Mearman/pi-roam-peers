// The plugin on the server: its kinds and the receiver route.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { servePeerDelivery } from "./caller/deliver.ts";
import { serveOutgoingKind } from "./caller/outgoing-kind.ts";
import { serveDiscovery } from "./discovery/index.ts";
import { serveLinkInventory } from "./page/inventory.server.ts";
import { serveIncomingKind } from "./receiver/incoming-kind.ts";
import { serveReceiverRequests } from "./receiver/requests.ts";
import { serveReceiverRoute } from "./receiver/route.ts";
import { serveIncomingStore } from "./receiver/store.ts";
import { serveToolsKind } from "./tools/kind.ts";

export default defineFacet((host) => {
	serveDiscovery(host);
	const onward = serveOutgoingKind(host);
	const receiver = serveReceiverRequests(host, serveReceiverRoute(host), undefined, onward);
	serveIncomingStore(host, receiver.ended);
	serveIncomingKind(host, receiver.stop);
	servePeerDelivery(host);
	serveToolsKind(host);
	serveLinkInventory(host);
});
