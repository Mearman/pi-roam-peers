// Incoming Settings in Pi's component harness.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS, IncomingKind } from "../contract.ts";
import { IncomingMake } from "../page/incoming.tsx";

for (const viewport of [
	{ width: 390, height: 844, phone: true },
	{ width: 1200, height: 900, phone: false },
]) {
	it(`F1 L4 L6 C4: make defaults and one-time offer at ${viewport.width}px`, async () => {
		const page = await componentPage({ as: "admin", viewport });
		const input = { limits: DEFAULT_LIMITS, lifeDays: DEFAULT_LIFE_DAYS };
		let submitted: unknown;
		page.render(
			<IncomingMake
				workspace={page.team}
				blocked={false}
				onState={(state) => {
					submitted = state;
				}}
			/>,
		);
		await page.screen.findByText(/place of its own/);
		assert.deepEqual(submitted, { kind: "ready", input });
		const thing = await page.make(IncomingKind, { input });
		const settings = <ThingPart part="Settings" workspace={page.team} thing={thing} />;
		page.render(settings);
		await page.user.click(await page.screen.findByRole("button", { name: "Make offer" }));
		const code = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Offer code" });
		assert.ok(code.value.length > 0);
		assert.equal(code.selectionStart, 0);
		assert.equal(code.selectionEnd, code.value.length);
		assert.ok(!location.href.includes(code.value));
		page.render(null);
		assert.equal(page.screen.queryByRole("textbox", { name: "Offer code" }), null);
		page.render(settings);
		await page.user.click(await page.screen.findByRole("button", { name: "Withdraw offer" }));
		await page.screen.findByText("No offer made yet");
		assert.equal(page.screen.queryByRole("textbox", { name: "Offer code" }), null);
	});
}
