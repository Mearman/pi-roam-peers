import {
	bool,
	callerKeyOf,
	contribute,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { Gives, Http, PublicAddresses, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { VERSIONS } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import { Announcement, AnnouncingKind, SetAnnouncement } from "./announcing-kind.ts";
import { HELLO_PATH } from "./contract.ts";
import { followLanAnnouncement, lanOrigin, type OpenMulticast } from "./mdns.ts";

const Setting = peersPlugin.document("announcement", {
	version: 1,
	schema: Announcement,
	initial: () => ({ enabled: false, name: "" }),
	persist: true,
	checkpointWhen: () => true,
});

const Announcing = peersPlugin.local("announcing-setting", {
	version: 1,
	params: {},
	members: {
		announcement: Announcement,
		lanAddressReady: bool(),
		setAnnouncement: SetAnnouncement,
	},
});

/** Serves the setting and the anonymous greeting. The setting is read on every request. */
export function serveHello(host: FacetHost<PiRoamPrincipal>, multicast: OpenMulticast): void {
	host.serve(Announcing, (_params, self) => {
		const setting = self.document(Setting);
		const addresses = self.registry(PublicAddresses);
		return {
			announcement: setting,
			lanAddressReady: self.derive([addresses], ([current]) => lanOrigin(current) !== ""),
			setAnnouncement: async ({ enabled, name }, ctx) => {
				const chosen = name?.trim();
				if (enabled && !chosen) throw invalid("args", "Choose a name to announce.");
				await setting.change((draft) => {
					draft.enabled = enabled;
					if (chosen) draft.name = chosen;
				}, ctx);
				return null;
			},
		};
	});
	thingServer(host, AnnouncingKind, {
		implement: ({ self, caller }) => {
			const setting = self.get(Announcing, {});
			return {
				announcement: () => setting.announcement,
				lanAddressReady: () => setting.lanAddressReady,
				setAnnouncement: async (args, ctx) => {
					const pi = await (await ctx.get(Things, {})).pi({}, ctx);
					const { answers } = await ctx.get(Gives, { workspace: pi, callerKey: callerKeyOf(caller) });
					const grants = await until(answers, () => true, ctx);
					if (!grants[pi]?.ticks.includes("share")) throw forbidden("Admin of Pi is required.");
					return setting.setAnnouncement(args, ctx);
				},
			};
		},
	});
	contribute(host, peersPlugin.id("hello"), (self) => {
		const setting = self.get(Announcing, {});
		const lan = self.derive([setting.announcement, self.registry(PublicAddresses)], ([announcement, addresses]) => ({
			...announcement,
			origin: lanOrigin(addresses),
		}));
		self.onLive((ctx) => followLanAnnouncement(lan, ctx, multicast));
		self.contribute(Http, {
			routes: {
				[`GET ${HELLO_PATH}`]: {
					public: true,
					handler: async () => {
						const { enabled, name } = setting.announcement.value;
						if (!enabled) return { kind: "error", status: 404 };
						return {
							kind: "json",
							headers: { "cache-control": "no-store" },
							value: { versions: [...VERSIONS], name },
						};
					},
				},
			},
		});
	});
}
