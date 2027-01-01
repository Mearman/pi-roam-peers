// The kind of a link into this server: who may make one, who is given what, and what its methods answer.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type KindServer, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS, IncomingKind, MAX_LIFE_DAYS } from "../contract.ts";
import { NOT_BUILT } from "../messages.ts";
import { AGENTS, made, peersServer, personAs, ROLES, SESSION } from "./parties.ts";

const INPUT = { limits: DEFAULT_LIMITS, lifeDays: DEFAULT_LIFE_DAYS };

/** Every member and tick of the kind, as an administrator is given them. */
const ALL = ["link", "manage", "offer", "read", "revoke", "setExpiry", "setLimits", "tasks", "withdraw"];

let k: KindServer<typeof IncomingKind>;
let place: WorkspaceId;
beforeEach(async () => {
	k = await peersServer(IncomingKind);
	place = await k.workspace(SESSION);
});
afterEach(() => k.close());

/** The session's agents as Admin of the link's place: only `for: "people"` can then keep them out. */
function adminAgents(): Promise<unknown> {
	return k.role(place, place, { kind: "agent", session: SESSION }, "admin");
}

describe("who may make a link into this server", () => {
	const expected = {
		admin: "made",
		editor: "makeNeedsRung",
		participant: "no make",
		viewer: "no make",
		outsider: "nothing given",
	} as const;
	for (const role of ROLES) {
		const who = role ?? "outsider";
		it(`${who}: ${expected[who]}`, async () => {
			const person = await personAs(k, place, role);
			assert.equal(await made(k, IncomingKind, person, place, INPUT), expected[who]);
		});
	}
	it("the place's agents, also as Admin: people only", async () => {
		await adminAgents();
		assert.equal(await made(k, IncomingKind, AGENTS, place, INPUT), "makePeopleOnly");
	});
});

describe("who is given what of a link into this server", () => {
	let thing: Awaited<ReturnType<KindServer<typeof IncomingKind>["thingIn"]>>;
	beforeEach(async () => {
		thing = await k.thingIn(place, "From the laptop", INPUT);
	});

	it("an administrator reads and manages it", async () => {
		assert.deepEqual(await k.granted(await personAs(k, place, "admin"), place, thing), ALL);
	});

	for (const role of ROLES.filter((each) => each !== "admin")) {
		it(`${role ?? "an outsider"} is given nothing`, async () => {
			await refused(k.granted(await personAs(k, place, role), place, thing));
		});
	}

	it("the place's agents are given nothing, also as Admin", async () => {
		await refused(k.granted(AGENTS, place, thing));
		await adminAgents();
		await refused(k.granted(AGENTS, place, thing));
	});

	it("the agents of a session below the link's place are given nothing", async () => {
		const above = await k.thingIn(k.pi, "From the rack", INPUT);
		await adminAgents();
		await refused(k.granted(AGENTS, place, above));
	});

	it("shows a new link with no tasks", async () => {
		await k.holding(await personAs(k, place, "admin"), place, thing, async (ref, ctx) => {
			await until(ref.link!, (link) => link?.state === "new", within("the link", ctx));
			await until(ref.tasks!, (tasks) => tasks?.length === 0, within("the tasks", ctx));
		});
	});

	it("answers every change with not built yet", async () => {
		await k.holding(await personAs(k, place, "admin"), place, thing, async (ref, ctx) => {
			const calls = [
				() => ref.offer!({}, ctx),
				() => ref.withdraw!(ctx),
				() => ref.setLimits!({ limits: DEFAULT_LIMITS }, ctx),
				() => ref.setExpiry!({ lifeDays: MAX_LIFE_DAYS }, ctx),
				() => ref.revoke!(ctx),
			];
			for (const call of calls) await assert.rejects(call, { code: "invalid", message: NOT_BUILT });
		});
	});

	it("L6: refuses an expiry more than 365 days ahead before anything runs", async () => {
		await k.holding(await personAs(k, place, "admin"), place, thing, async (ref, ctx) => {
			await assert.rejects(
				ref.setExpiry!({ lifeDays: MAX_LIFE_DAYS + 1 }, ctx),
				(error: Error) => error.message !== NOT_BUILT,
			);
		});
	});

	it("refuses the next call once the right is taken away while the link is held", async () => {
		const admin = await personAs(k, place, "admin");
		await k.holding(admin, place, thing, async (ref, ctx) => {
			await assert.rejects(ref.revoke!(ctx), { message: NOT_BUILT });
			await k.role(place, place, { kind: "person", person: admin.person }, "editor");
			await refused(ref.revoke!(ctx));
		});
	});
});
