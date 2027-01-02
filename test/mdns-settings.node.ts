import { BACKGROUND_CONTEXT, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { caseServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AnnouncingKind } from "../src/discovery/announcing-kind.ts";

/** Finds the real server's seeded peer discovery settings. */
export async function announcingThing() {
	return caseServer().host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: AnnouncingKind.name });
		return until(thing, (id) => id !== undefined && id.length > 0, within("peer discovery settings", ctx));
	}, BACKGROUND_CONTEXT);
}
