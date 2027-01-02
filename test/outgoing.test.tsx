// Outgoing Settings and its state messages in Chromium.

import assert from "node:assert/strict";
import { it } from "node:test";
import { invalid } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { fireEvent } from "@testing-library/dom";
import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS, IncomingKind, OutgoingKind, type OutgoingLink } from "../src/contract.ts";
import { OutgoingDetails } from "../src/page/outgoing.tsx";
import { offlineOffer } from "./outgoing.node.ts";

for (const viewport of [
	{ width: 390, height: 844, phone: true },
	{ width: 1200, height: 900, phone: false },
]) {
	it(`F7 L8 L9 Q2 V2: preview, form, edit and close at ${viewport.width}px`, async () => {
		const page = await componentPage({ as: "admin", viewport });
		const incoming = await page.make(IncomingKind, {
			input: { limits: DEFAULT_LIMITS, lifeDays: DEFAULT_LIFE_DAYS },
		});
		const outgoing = await page.make(OutgoingKind);
		page.render(<ThingPart part="Settings" workspace={page.team} thing={incoming} />);
		await page.user.click(await page.screen.findByRole("button", { name: "Make offer" }));
		const code = (await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Offer code" })).value;
		page.render(<ThingPart part="Settings" workspace={page.team} thing={outgoing} />);
		const box = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Paste offer code" });
		const read = page.screen.getByRole("button", { name: "Read offer code" });
		fireEvent.change(box, { target: { value: "pirp999.invalid" } });
		await page.user.click(read);
		await page.screen.findByText(/another version/);
		fireEvent.change(box, { target: { value: "not a code" } });
		await page.user.click(read);
		await page.screen.findByText(/not an offer code/);
		fireEvent.change(box, { target: { value: `  ${code}  ` } });
		const reading = page.calls.hold(OutgoingKind.contract, "readCode");
		await page.user.click(read);
		assert.ok(
			JSON.stringify((await reading.made).args) === JSON.stringify([{ code }]),
			"the call carries the trimmed code",
		);
		reading.release();
		await page.screen.findByText("Lasts 30 days from forming");
		await page.screen.findByText(/Calls itself/);
		assert.equal(
			page.calls.log.some(({ method }) => method === "redeem"),
			false,
		);
		await page.user.click(page.screen.getByRole("button", { name: "Form link" }));
		await page.screen.findByText("In use");
		assert.equal(page.screen.queryByRole("textbox", { name: "Paste offer code" }), null);
		assert.ok(!location.href.includes(code));
		await page.user.click(page.screen.getByRole("switch", { name: "Agents here may use this link" }));
		const addressField = page.screen.getByRole<HTMLTextAreaElement>("textbox", {
			name: "Receiver addresses, one per line",
		});
		const newAddress = "http://127.0.0.1:1";
		fireEvent.change(addressField, {
			target: { value: viewport.phone ? `${addressField.value}\n${newAddress}` : newAddress },
		});
		const saving = page.calls.holdAnswer(OutgoingKind.contract, "setAddresses");
		await page.user.click(page.screen.getByRole("button", { name: "Save addresses" }));
		await saving.answered;
		assert.ok(page.screen.getByRole("button", { name: "Find Pis" }));
		saving.release();
		await page.screen.findByText(newAddress, { selector: "li > bdi" });
		await page.loaded();
		await page.user.click(page.screen.getByRole("button", { name: "Close link" }));
		await page.screen.findByText("Running tasks stop when the other Pi receives the close request.");
		assert.equal(
			page.calls.log.some(({ method }) => method === "close"),
			false,
		);
		await page.user.click(page.screen.getByRole("button", { name: /^Close$/ }));
		if (!viewport.phone) {
			await page.screen.findByText("Closing, not confirmed: tasks may still run on the other server");
			await page.user.click(page.screen.getByRole("button", { name: "Give up" }));
			await page.screen.findByText("The other server never confirmed the closing: tasks may still run there");
		}
		await page.screen.findByText("Closed");
	});
}

it("L8 R2 V2 Q6: every state, end reason and reachability is shown in words", async () => {
	const page = await componentPage();
	const answered = {
		claimedName: "Test Pi",
		addresses: ["https://peer.example"],
		limits: DEFAULT_LIMITS,
		expiresAt: Date.now() + 60_000,
		lastAnswerAt: Date.now(),
	};
	const cases: readonly (readonly [OutgoingLink, ...string[]])[] = [
		[{ state: "new" }, "No code entered yet"],
		[
			{ ...answered, state: "forming", lifeDays: 30, reachability: { reason: "no-connection" } },
			"Forming the link, not finished",
			"No connection to the other server",
		],
		[
			{ ...answered, state: "in-use", reachability: { reason: "reachable" } },
			"In use",
			"The other server can be reached",
		],
		[
			{ ...answered, state: "in-use", expiresAt: 1, reachability: { reason: "reachable" } },
			"The last reported expiry has passed.",
		],
		[
			{ ...answered, state: "expired", reachability: { reason: "not-this-server" } },
			"Expired: no new work can be handed over",
			"The answer could not be verified as coming from the other server",
		],
		[{ ...answered, state: "revoked" }, "Revoked by the other server"],
		[
			{
				...answered,
				state: "closing",
				why: "gone-back",
				reachability: { reason: "other-version", versions: [2, 1] },
			},
			"Closing, not confirmed: tasks may still run on the other server",
			"One of the two servers went back to older records",
			"Unverified hint: the address advertised protocol versions 2, 1",
		],
		[
			{ ...answered, state: "closed", why: "restored", confirmed: false },
			"Closed",
			"Ended because this server’s records were put back from a copy",
			"The other server never confirmed the closing: tasks may still run there",
		],
		[
			{ ...answered, state: "closed", why: "version", confirmed: true },
			"This server no longer supports the link’s protocol version: tasks may still run on the other server",
		],
		[{ ...answered, state: "closed", why: "administrator", confirmed: true }, "Closed here"],
		[
			{ ...answered, state: "failed", reason: "unanswered", reachability: { reason: "bad-answer" } },
			"The link could not be formed",
			"The other server's report page is missing a report",
			"No answer came in time. The code may have been used, withdrawn or too old.",
		],
	];
	for (const [link, ...lines] of cases) {
		page.render(<OutgoingDetails link={link} />);
		for (const line of lines) await page.screen.findByText(line);
	}
	page.render(null);
});

it("F7 L8: show a past code deadline and let the caller abandon forming", async () => {
	const page = await componentPage({ as: "admin" });
	const outgoing = await page.make(OutgoingKind);
	page.render(<ThingPart part="Settings" workspace={page.team} thing={outgoing} />);
	const field = await page.screen.findByRole("textbox", { name: "Paste offer code" });
	fireEvent.change(field, { target: { value: await offlineOffer(true) } });
	await page.user.click(page.screen.getByRole("button", { name: "Read offer code" }));
	await page.screen.findByText("This offer code’s ten minutes appear to be over by this Pi’s clock.");
	assert.equal(
		page.calls.log.some(({ method }) => method === "redeem"),
		false,
	);
	fireEvent.change(field, { target: { value: await offlineOffer(false) } });
	await page.user.click(page.screen.getByRole("button", { name: "Read offer code" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Form link" }));
	await page.screen.findByText("Forming the link, not finished");
	assert.ok(page.screen.queryByRole("textbox", { name: "Paste offer code" }) === null);
	await page.user.click(page.screen.getByRole("button", { name: "Give up" }));
	await page.screen.findByText("Closed");
});

it("L9: a viewer can see the outgoing state without management fields", async () => {
	const page = await componentPage({ as: "viewer" });
	const outgoing = await page.make(OutgoingKind);
	page.render(<ThingPart part="Settings" workspace={page.team} thing={outgoing} />);
	await page.screen.findByText("No code entered yet");
	assert.equal(page.screen.queryByRole("textbox"), null);
	assert.equal(page.screen.queryByRole("switch"), null);
	assert.equal(page.screen.queryByRole("button", { name: "Find Pis" }), null);
});

it("D1 D3 D4 D5: search starts on request and selecting a result only fills the address field", async () => {
	const page = await componentPage({ as: "admin" });
	const outgoing = await page.make(OutgoingKind);
	const render = () => page.render(<ThingPart part="Settings" workspace={page.team} thing={outgoing} />);
	render();
	const find = await page.screen.findByRole("button", { name: "Find Pis" });
	assert.ok(!page.calls.log.some(({ method }) => method === "searchPeers"));
	await page.user.click(find);
	await page.screen.findByText("Failing source: search failed");
	await page.screen.findByText("Tailscale: signed out");
	await page.screen.findByText(/No greeting. Unverified./);
	await page.screen.findByText("Listed Pi");
	await page.screen.findByText(/Use a direct address to link/);
	assert.equal(page.screen.queryByRole("button", { name: "Listed Pi" }), null);
	await page.user.click(await page.screen.findByRole("button", { name: "Scripted Pi" }));
	const field = page.screen.getByRole<HTMLInputElement>("textbox", { name: "Additional receiver address" });
	assert.equal(field.value, "http://127.0.0.1:1");
	assert.ok(page.screen.getByText("No code entered yet"));
	assert.equal(page.screen.queryByRole("button", { name: "Form link" }), null);
	assert.deepEqual(
		page.calls.log.filter(({ contract }) => contract === OutgoingKind.contract.name).map(({ method }) => method),
		["searchPeers"],
	);
	page.render(null);
	await page.loaded();
	render();
	assert.equal(
		(await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Additional receiver address" })).value,
		"",
	);
});

it("D4: a full offer needs an explicit choice to replace its last address", async () => {
	const page = await componentPage({ as: "admin" });
	const outgoing = await page.make(OutgoingKind);
	page.render(<ThingPart part="Settings" workspace={page.team} thing={outgoing} />);
	const origins = Array.from({ length: 8 }, (_, index) => `https://peer-${index}.example`);
	const code = await offlineOffer(false, origins);
	fireEvent.change(await page.screen.findByRole("textbox", { name: "Paste offer code" }), { target: { value: code } });
	await page.user.click(page.screen.getByRole("button", { name: "Find Pis" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Scripted Pi" }));
	await page.user.click(page.screen.getByRole("button", { name: "Read offer code" }));
	await page.screen.findByText(/replace https:\/\/peer-7\.example/);
	assert.equal(page.screen.queryByRole("button", { name: /^Form link$/ }), null);
	const form = page.calls.hold(OutgoingKind.contract, "redeem");
	await page.user.click(page.screen.getByRole("button", { name: "Form link and replace last address" }));
	assert.deepEqual((await form.made).args, [{ code, address: "http://127.0.0.1:1", replaceLast: true }]);
	form.refuse(invalid("args", "Redemption held by the test"));
});
