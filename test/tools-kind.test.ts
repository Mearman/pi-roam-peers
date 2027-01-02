// The agents' tool switches: who may make a set, who is given what, and one switch.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { sleep, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type KindServer, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { ToolsKind } from "../src/contract.ts";
import { AGENTS, made, peersServer, personAs, ROLES, SESSION } from "./parties.ts";

const READ = ["disabled", "read"];
const EDIT = ["disabled", "edit", "read", "switchTool"];
const USE = ["disabled", "read", "use"];

let k: KindServer<typeof ToolsKind>;
let place: WorkspaceId;
beforeEach(async () => {
	k = await peersServer(ToolsKind);
	place = await k.workspace(SESSION);
});
afterEach(() => k.close());

describe("who may make the tool switches of a place", () => {
	const expected = {
		admin: "made",
		editor: "made",
		participant: "no make",
		viewer: "no make",
		outsider: "nothing given",
	} as const;
	for (const role of ROLES) {
		const who = role ?? "outsider";
		it(`${who}: ${expected[who]}`, async () => {
			const person = await personAs(k, place, role);
			assert.equal(await made(k, ToolsKind, person, place, { disabled: [] }), expected[who]);
		});
	}
	it("the place's agents: only as Admin", async () => {
		assert.equal(await made(k, ToolsKind, AGENTS, place, { disabled: [] }), "makeNeedsRung");
		await k.role(place, place, { kind: "agent", session: SESSION }, "admin");
		assert.equal(await made(k, ToolsKind, AGENTS, place, { disabled: [] }), "made");
	});
});

describe("who is given what of the tool switches", () => {
	let thing: Awaited<ReturnType<KindServer<typeof ToolsKind>["thingIn"]>>;
	beforeEach(async () => {
		thing = await k.thingIn(place, "Linked Pis", { disabled: [] });
	});

	const expected = { admin: EDIT, editor: EDIT, participant: READ, viewer: READ } as const;
	for (const role of ["admin", "editor", "participant", "viewer"] as const) {
		it(role, async () => {
			assert.deepEqual(await k.granted(await personAs(k, place, role), place, thing), expected[role]);
		});
	}

	it("an outsider is given nothing", async () => {
		await refused(k.granted(await personAs(k, place, undefined), place, thing));
	});

	it("the place's agents use the tools", async () => {
		assert.deepEqual(await k.granted(AGENTS, place, thing), USE);
	});

	it("switches one tool off", async () => {
		await k.holding(await personAs(k, place, "editor"), place, thing, async (ref, ctx) => {
			assert.deepEqual(await ref.switchTool!({ tool: "start", on: false }, ctx), ["start"]);
			await until(ref.disabled!, (off) => off?.join() === "start", within("the switch", ctx));
		});
	});

	it("takes the switch away from an editor made a viewer while holding it", async () => {
		const editor = await personAs(k, place, "editor");
		await k.holding(editor, place, thing, async (ref, ctx) => {
			await k.role(place, place, { kind: "person", person: editor.person }, "viewer");
			const left = within("Edit taken away", ctx);
			while (ref.switchTool !== undefined) await sleep(10, left);
		});
	});
});
