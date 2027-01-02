// Server-side lookups for the component cases.

import { BACKGROUND_CONTEXT, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { caseServer, within } from "@earendil-works/pi-roam/v1/testing";
import { LinkInventoryKind } from "../src/contract.ts";

export async function inventoryThing() {
	return caseServer().host.root(async (ctx) => {
		const inventory = await ctx.get(OneThing, { kind: LinkInventoryKind.name });
		return until(inventory.thing, (thing) => thing !== undefined && thing.length > 0, within("the inventory", ctx));
	}, BACKGROUND_CONTEXT);
}
