import { admin, bool, method, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { MAX_NAME_LENGTH, NameSchema } from "../core/limits.ts";
import { messages } from "../messages.ts";
import { peersPlugin } from "../plugin.ts";

export const SetAnnouncement = method(obj({ enabled: bool(), name: opt(NameSchema) }));
export const Announcement = obj({ enabled: bool(), name: str({ max: MAX_NAME_LENGTH }) });

/** The Pi-wide announcement setting, controlled by people with Admin of Pi. */
export const AnnouncingKind = peersPlugin.thing("announcing", {
	version: 1,
	seed: { name: "Peer discovery", input: {} },
	input: obj({}),
	state: { announcement: Announcement, lanAddressReady: bool() },
	methods: { setAnnouncement: SetAnnouncement },
	ticks: {
		manage: {
			label: messages.message("manageAnnouncement"),
			atLeast: admin,
			for: "people",
			gives: ["announcement", "lanAddressReady", "setAnnouncement"],
		},
	},
});
