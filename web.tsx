// The plugin's link Settings, task views and translations.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { LinkIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { IncomingKind, LinkInventoryKind, OutgoingKind, PeerReport } from "./contract.ts";
import { AnnouncingKind } from "./discovery/announcing-kind.ts";
import { ANNOUNCING_READ, AnnouncingSettings } from "./discovery/settings.tsx";
import { messages } from "./messages.ts";
import { INCOMING_READ, IncomingMake, IncomingSettings } from "./page/incoming.tsx";
import { INVENTORY_READ, LinkInventory } from "./page/inventory.tsx";
import { OUTGOING_READ, OutgoingSettings } from "./page/outgoing.tsx";
import { ReportEntry } from "./page/report.tsx";
import { IncomingTasks, OutgoingTasks, TASKS_READ, TasksView } from "./page/tasks.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	entryRenderer(self, PeerReport, ReportEntry);
	const view = { id: TasksView, title: messages.message("tasksView"), area: "main", read: TASKS_READ } as const;
	thingPage(self, IncomingKind, {
		title: messages.message("kindIncoming"),
		icon: LinkIcon,
		configuration: true,
		views: [{ ...view, component: IncomingTasks }],
		face: { manage: [] },
		make: { component: IncomingMake },
		settings: { component: IncomingSettings, read: INCOMING_READ },
	});
	thingPage(self, OutgoingKind, {
		title: messages.message("kindOutgoing"),
		icon: LinkIcon,
		configuration: true,
		settings: { component: OutgoingSettings, read: OUTGOING_READ },
		views: [{ ...view, component: OutgoingTasks }],
	});
	thingPage(self, AnnouncingKind, {
		title: messages.message("peerDiscovery"),
		icon: LinkIcon,
		configuration: true,
		views: [],
		settings: { component: AnnouncingSettings, read: ANNOUNCING_READ },
	});
	thingPage(self, LinkInventoryKind, {
		title: messages.message("kindLinkInventory"),
		icon: LinkIcon,
		configuration: true,
		views: [],
		settings: { component: LinkInventory, read: INVENTORY_READ },
	});
});
