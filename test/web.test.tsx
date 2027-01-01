// The plugin's page facet in a real browser.

import assert from "node:assert/strict";
import { it } from "node:test";
import { hostLanguage } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { peersPlugin } from "../plugin.ts";
import web from "../web.tsx";

it("gives the page the plugin's texts", async () => {
	const page = await componentPage({ builtIns: [], facets: [{ name: peersPlugin.name, facet: web }] });
	await waitFor(() => {
		const english = hostLanguage(page.host).read()?.translations.catalogs.get(peersPlugin.name)?.get("en");
		assert.ok(english !== undefined, "the plugin's English catalogue");
	});
});
