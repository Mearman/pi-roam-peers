// The plugin's page facet in a real browser.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, hostLanguage, until } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { EntryRenderers } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { PeerReport } from "../src/contract.ts";
import { peersPlugin } from "../src/plugin.ts";

it("gives the page the plugin's texts", async () => {
	const page = await componentPage();
	await waitFor(() => {
		const english = hostLanguage(page.host).read()?.translations.catalogs.get(peersPlugin.name)?.get("en");
		assert.ok(english !== undefined, "the plugin's English catalogue");
	});
});

it("V3: the peer report renderer shows sender, outcome and untrusted text without links", async () => {
	const page = await componentPage();
	const text =
		"[Result](https://example.invalid/report)\n![external image](https://example.invalid/pixel) <script>bad()</script>";

	const registry = await page.host.registry(EntryRenderers, BACKGROUND_CONTEXT);
	const { component: Report } = await until(
		registry,
		(entries) => entries.has(PeerReport.kind),
		BACKGROUND_CONTEXT,
	).then((entries) => {
		const renderer = entries.get(PeerReport.kind);
		assert.ok(renderer);
		return renderer.value;
	});
	page.render(
		<Report
			entry={{
				kind: PeerReport.kind,
				data: {
					from: "Lab <remote>",
					status: "Input answered (answer cut short).",
					task: "Check samples",
					text,
				},
			}}
			committed={undefined}
			session={ids.session("report-test")}
			conversation={ids.conversation("1")}
		/>,
	);
	assert.ok(await page.screen.findByText("Lab <remote>"));
	assert.ok(page.screen.getByText("Input answered (answer cut short)."));
	assert.equal(document.querySelector("a[href]"), null);
	const body = page.screen.getByText(text, { normalizer: (value) => value });
	assert.equal(getComputedStyle(body).whiteSpace, "pre-wrap");
	assert.equal(body.querySelector("img, script"), null);
});
