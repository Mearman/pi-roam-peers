import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { announcingThing } from "./mdns-settings.node.ts";

it("D3: narrow Peer discovery Settings explains the missing HTTPS address while the owner changes the opt-in", async () => {
	const page = await componentPage({ as: "owner", viewport: { width: 390, height: 844, phone: true } });
	const thing = await announcingThing();
	assert.ok(thing);
	page.render(<ThingPart part="Settings" workspace={page.pi} thing={thing} />);
	const note = "This Pi needs an HTTPS address to be found on the local network.";
	await page.loaded();
	assert.ok(page.screen.getByText(note));
	const name = page.screen.getByRole("textbox", { name: "Public name for this Pi" });
	const announce = () => page.screen.getByRole("switch", { name: "Let other Pis find this one" });
	assert.equal(announce().getAttribute("aria-checked"), "false");
	await page.user.type(name, "The workshop");
	await page.user.tab();
	assert.equal(document.activeElement, announce());
	await page.user.keyboard("[Space]");
	await waitFor(() => assert.equal(announce().getAttribute("aria-checked"), "true"));
	assert.ok(page.screen.getByText(note));
	await page.user.click(announce());
	await waitFor(() => assert.equal(announce().getAttribute("aria-checked"), "false"));
});
