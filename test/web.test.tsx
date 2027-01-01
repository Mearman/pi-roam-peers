// The plugin's page facet, on Pi Roam's page stand-ins.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, hostLanguage } from "@earendil-works/pi-roam/v1";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { peersPlugin } from "../plugin.ts";
import web from "../web.tsx";

it("gives the page the plugin's texts", async () => {
	const page = await pageStandIns({ facets: [{ name: peersPlugin.name, facet: web }] }, context);
	try {
		await waitFor(() => {
			const english = hostLanguage(page.host).read()?.translations.catalogs.get(peersPlugin.name)?.get("en");
			assert.ok(english !== undefined, "the plugin's English catalogue");
		});
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});
