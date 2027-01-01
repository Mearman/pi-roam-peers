// The plugin's link Settings and translations.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { LinkIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { IncomingKind, LinkInventoryKind, OutgoingKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { INCOMING_READ, IncomingMake, IncomingSettings } from "./page/incoming.tsx";
import { INVENTORY_READ, LinkInventory } from "./page/inventory.tsx";

import { OUTGOING_READ, OutgoingSettings } from "./page/outgoing.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, IncomingKind, {
		title: messages.message("kindIncoming"),
		icon: LinkIcon,
		configuration: true,
		views: [],
		face: { manage: [] },
		make: { component: IncomingMake },
		settings: { component: IncomingSettings, read: INCOMING_READ },
	});
	thingPage(self, OutgoingKind, {
		title: messages.message("kindOutgoing"),
		icon: LinkIcon,
		configuration: true,
		views: [],
		settings: { component: OutgoingSettings, read: OUTGOING_READ },
	});
	thingPage(self, LinkInventoryKind, {
		title: messages.message("kindLinkInventory"),
		icon: LinkIcon,
		configuration: true,
		views: [],
		settings: { component: LinkInventory, read: INVENTORY_READ },
	});
});
