// Incoming Settings in Pi's component harness.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS, IncomingKind, type IncomingLink, OutgoingKind } from "../src/contract.ts";
import { IncomingDetails, IncomingMake } from "../src/page/incoming.tsx";
import { inventoryThing } from "./incoming.node.ts";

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
		await page.screen.findByText(/^Offer code expires in /);
		const writeText = navigator.clipboard.writeText;
		let copied = "";
		try {
			navigator.clipboard.writeText = async (value) => {
				copied = value;
			};
			await page.user.click(page.screen.getByRole("button", { name: "Copy code" }));
			await waitFor(() => assert.ok(copied === code.value));
		} finally {
			navigator.clipboard.writeText = writeText;
		}
		page.render(<div>Elsewhere</div>);
		await page.screen.findByText("Elsewhere");
		assert.ok(page.screen.queryByRole("textbox", { name: "Offer code" }) === null);
		page.render(<ThingPart part="Settings" workspace={page.team} thing={thing} readOnly />);
		await page.screen.findByText("Offer made, waiting to be used");
		assert.ok(page.screen.queryByRole("button", { name: "Withdraw offer" }) === null);
		page.render(settings);
		const withdraw = await page.screen.findByRole("button", { name: "Withdraw offer" });
		assert.ok(page.screen.queryByRole("textbox", { name: "Offer code" }) === null);
		await page.user.click(withdraw);
		await page.screen.findByText("No offer made yet");
		assert.ok(page.screen.queryByRole("textbox", { name: "Offer code" }) === null);
	});
}

it("F7 L4 L6 L7 V2: form, edit, revoke and remove a link", async () => {
	const page = await componentPage({ as: "admin" });
	const incoming = await page.make(IncomingKind, { input: { limits: DEFAULT_LIMITS, lifeDays: DEFAULT_LIFE_DAYS } });
	const outgoing = await page.make(OutgoingKind);
	page.render(<ThingPart part="Settings" workspace={page.team} thing={incoming} />);
	await page.user.click(await page.screen.findByRole("button", { name: "Make offer" }));
	const code = (await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Offer code" })).value;
	await page.host.root(async (ctx) => {
		const caller = await ctx.get(OutgoingKind.contract, { workspace: page.team, thing: outgoing });
		assert.ok(caller.redeem);
		await caller.redeem({ code }, ctx);
	}, BACKGROUND_CONTEXT);
	await page.screen.findByText("In use");
	await page.screen.findByText(/Calls itself/);
	assert.ok(page.screen.queryByRole("textbox", { name: "Offer code" }) === null);
	const followUps = page.screen.getByRole("switch", { name: "Follow-ups" });
	await page.user.click(followUps);
	const limits = page.calls.hold(IncomingKind.contract, "setLimits");
	await page.user.click(page.screen.getByRole("button", { name: "Save limits" }));
	assert.deepEqual((await limits.made).args, [{ limits: { ...DEFAULT_LIMITS, followUps: false } }]);
	limits.release();
	await page.user.click(page.screen.getByRole("button", { name: "Set expiry" }));
	await page.user.click(page.screen.getByRole("button", { name: "Revoke link" }));
	await page.screen.findByText("Running tasks will stop.");
	assert.equal(
		page.calls.log.some(({ method }) => method === "revoke"),
		false,
	);
	await page.user.click(page.screen.getByRole("button", { name: /^Revoke$/ }));
	await page.screen.findByText("Revoked here");
	await page.user.click(await page.screen.findByRole("button", { name: "Remove from the list" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Remove ended link" }));
	await page.loaded();
	assert.equal(page.screen.queryByText("Revoked here"), null);
});

it("L6 L7 Q3 R2 V2: incoming Settings describe authenticated requests and end replies", async () => {
	const page = await componentPage();
	const facts = { claimedName: "Example Pi", person: page.person, limits: DEFAULT_LIMITS, expiresAt: 1 };
	const cases: readonly (readonly [IncomingLink, string])[] = [
		[{ ...facts, state: "waiting" }, "Offer used, waiting for the other server to confirm"],
		[{ ...facts, state: "expired", lastAskedAt: 1 }, "Expired: no new work is accepted"],
		[
			{ ...facts, state: "ended", why: "gone-back", callerTold: false },
			"One of the two servers went back to older records",
		],
		[{ ...facts, state: "ended", why: "revoked", callerTold: true }, "Revoked here"],
		[{ ...facts, state: "ended", why: "closed", callerTold: true }, "Closed by the other server"],
		[
			{ ...facts, state: "ended", why: "unconfirmed", callerTold: false },
			"The other server never confirmed the link",
		],
		[
			{ ...facts, state: "ended", why: "restored", callerTold: false },
			"Ended because this server’s records were put back from a copy",
		],
		[
			{ ...facts, state: "ended", why: "version", callerTold: false },
			"This server no longer supports the link’s protocol version",
		],
	];
	for (const [link, line] of cases) {
		page.render(<IncomingDetails link={link} />);
		await page.screen.findByText(line);
		if ("lastAskedAt" in link && link.lastAskedAt !== undefined)
			await page.screen.findByText("Last authenticated request");
		if (link.state === "ended")
			await page.screen.findByText(link.callerTold ? "End reply recorded" : "No end reply recorded yet");
	}
});

for (const as of ["owner", "admin"] as const) {
	it(`R2: the Pi inventory's read belongs to owners (${as})`, async () => {
		const page = await componentPage({ as });
		await page.make(IncomingKind, {
			name: "Incoming example",
			input: { limits: DEFAULT_LIMITS, lifeDays: DEFAULT_LIFE_DAYS },
		});
		await page.make(OutgoingKind, { name: "Outgoing example" });
		const inventory = await inventoryThing();
		assert.ok(inventory);
		page.render(<ThingPart part="Settings" workspace={page.pi} thing={inventory} />);
		if (as === "owner") {
			await page.screen.findByRole("link", { name: /Incoming example/ });
			await page.screen.findByRole("link", { name: /Outgoing example/ });
			await page.screen.findByText("No offer made yet");
			await page.screen.findByText("No code entered yet");
			assert.ok(page.screen.queryByRole("button", { name: "Make offer" }) === null);
		} else {
			await page.loaded();
			assert.ok(page.screen.queryByText("Incoming example") === null);
			assert.ok(page.screen.queryByText("Outgoing example") === null);
		}
	});
}
