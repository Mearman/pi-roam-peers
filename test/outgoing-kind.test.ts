// The kind of a link to another server: who may make one, who is given what, and what its methods answer.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { type PiRoamPrincipal, sleep, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type KindServer, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { OutgoingKind } from "../src/contract.ts";
import { AGENTS, made, peersServer, personAs, ROLES, SESSION } from "./parties.ts";

const READ = ["agentsMayUse", "link", "moreTasks", "read", "taskDetails", "tasks"];
const USE = ["agentsMayUse", "link", "moreTasks", "read", "send", "start", "stop", "taskDetails", "tasks", "use"];
const AGENT_READ = ["agentsMayUse", "link", "moreTasks", "read", "stop", "stopOwn", "taskDetails", "tasks"];
const AGENT_USE = [
	"agentsMayUse",
	"link",
	"moreTasks",
	"read",
	"send",
	"start",
	"stop",
	"stopOwn",
	"taskDetails",
	"tasks",
	"use",
];
const MANAGE = [
	"agentsMayUse",
	"close",
	"giveUp",
	"link",
	"manage",
	"moreTasks",
	"read",
	"readCode",
	"redeem",
	"searchPeers",
	"send",
	"setAddresses",
	"setAgentsMayUse",
	"start",
	"stop",
	"taskDetails",
	"tasks",
	"use",
];

const ID = "00000000-0000-4000-8000-000000000001";

let k: KindServer<typeof OutgoingKind>;
let place: WorkspaceId;
beforeEach(async () => {
	k = await peersServer(OutgoingKind);
	place = await k.workspace(SESSION);
});
afterEach(() => k.close());

describe("who may make a link to another server", () => {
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
			assert.equal(await made(k, OutgoingKind, await personAs(k, place, role), place, {}), expected[who]);
		});
	}
	it("the place's agents, also as Admin: people only", async () => {
		await k.role(place, place, { kind: "agent", session: SESSION }, "admin");
		assert.equal(await made(k, OutgoingKind, AGENTS, place, {}), "makePeopleOnly");
	});
});

describe("who is given what of a link to another server", () => {
	let thing: Awaited<ReturnType<KindServer<typeof OutgoingKind>["thingIn"]>>;
	beforeEach(async () => {
		thing = await k.thingIn(place, "The workstation");
	});

	const expected = { admin: MANAGE, editor: USE, participant: USE, viewer: READ } as const;
	for (const role of ["admin", "editor", "participant", "viewer"] as const) {
		it(`L9: ${role}`, async () => {
			assert.deepEqual(await k.granted(await personAs(k, place, role), place, thing), expected[role]);
		});
	}

	it("an outsider is given nothing", async () => {
		await refused(k.granted(await personAs(k, place, undefined), place, thing));
	});

	it("L9: the place's agents may use a new link, and never manage it, also as Admin", async () => {
		assert.deepEqual(await k.granted(AGENTS, place, thing), AGENT_USE);
		await k.role(place, place, { kind: "agent", session: SESSION }, "admin");
		assert.deepEqual(await k.granted(AGENTS, place, thing), AGENT_USE);
	});

	it("L9: an administrator takes Use from one person or one session's agents on the link itself", async () => {
		const person = await personAs(k, place, "participant");
		await k.role(place, thing, { kind: "person", person: person.person }, "viewer");
		assert.deepEqual(await k.granted(person, place, thing), READ);
		assert.deepEqual(await k.granted(AGENTS, place, thing), AGENT_USE);
		await k.role(place, thing, { kind: "agent", session: SESSION }, "viewer");
		assert.deepEqual(await k.granted(AGENTS, place, thing), AGENT_READ);
	});

	it("shows a new link with no tasks, which the agents of its place may use", async () => {
		await k.holding(await personAs(k, place, "viewer"), place, thing, async (ref, ctx) => {
			await until(ref.link!, (link) => link?.state === "new", within("the link", ctx));
			await until(ref.tasks!, (tasks) => tasks?.rows.length === 0, within("the tasks", ctx));
			await until(ref.agentsMayUse!, (allowed) => allowed === true, within("the agents' switch", ctx));
		});
	});

	it("T6: refuses task operations before a link is formed", async () => {
		await k.holding(await personAs(k, place, "admin"), place, thing, async (ref, ctx) => {
			const calls = [
				() => ref.start!({ task: ID, text: "Run the tests" }, ctx),
				() => ref.send!({ task: ID, input: ID, text: "And again" }, ctx),
				() => ref.stop!({ task: ID }, ctx),
			];
			for (const call of calls) await assert.rejects(call, { code: "invalid" });
		});
	});

	it("F7 and L9: invalid codes are refused and the agents' switch is stored independently", async () => {
		const admin = await personAs(k, place, "admin");
		await k.holding(admin, place, thing, async (ref, ctx) => {
			await assert.rejects(ref.readCode!({ code: "pirp1.x" }, ctx), { code: "invalid" });
			await ref.setAgentsMayUse!({ allowed: false }, ctx);
		});
		await k.reload();
		await k.holding(admin, place, thing, async (ref, ctx) => {
			await until(ref.agentsMayUse!, (allowed) => allowed === false, within("the persisted switch", ctx));
		});
	});

	it("refuses a task name with a control character before anything runs", async () => {
		await k.holding(await personAs(k, place, "participant"), place, thing, async (ref, ctx) => {
			const start = (name: string) => ref.start!({ task: ID, text: "Run the tests", name }, ctx);
			await assert.rejects(start("Nightly tests, café"), { message: "This link is not in use." });
			await assert.rejects(start("two\nlines"), (error: Error) => error.message !== "This link is not in use.");
		});
	});

	const takenAway = async (principal: PiRoamPrincipal, party: Parameters<typeof k.role>[2]): Promise<void> => {
		await k.holding(principal, place, thing, async (ref, ctx) => {
			await assert.rejects(ref.stop!({ task: ID }, ctx), { code: "invalid" });
			await k.role(place, place, party, "viewer");
			const left = within("Use taken away", ctx);
			while (ref.start !== undefined || ref.send !== undefined) await sleep(10, left);
			assert.equal(ref.stop !== undefined, principal.kind === "worker");
			await until(ref.link!, (link) => link?.state === "new", within("the link, still read", ctx));
		});
	};

	it("L9: takes start, follow up and stop together from a person holding the link", async () => {
		const person = await personAs(k, place, "participant");
		await takenAway(person, { kind: "person", person: person.person });
	});

	it("L9: takes start, follow up and stop together from agents holding the link", async () => {
		await takenAway(AGENTS, { kind: "agent", session: SESSION });
	});
});

describe("a link that lives above the session's place", () => {
	let thing: Awaited<ReturnType<KindServer<typeof OutgoingKind>["thingIn"]>>;
	beforeEach(async () => {
		thing = await k.thingIn(k.pi, "The workstation");
	});

	it("L9: may be used by the session's agents", async () => {
		assert.deepEqual(await k.granted(AGENTS, place, thing), AGENT_USE);
	});

	it("L9: a Viewer row on the link takes Use at its own place only, a None row takes the link whole", async () => {
		const editor = await k.person("Pat");
		const party = { kind: "person", person: editor.person } as const;
		await k.role(k.pi, thing, party, "viewer");
		assert.deepEqual(await k.granted(editor, k.pi, thing), READ);
		// Pi gap: through a place below, the role there still gives Participant, whatever a row on the thing says.
		assert.deepEqual(await k.granted(editor, place, thing), USE);
		await k.role(k.pi, thing, party, "none");
		await refused(k.granted(editor, place, thing));
		await k.role(k.pi, thing, { kind: "agent", session: SESSION }, "none");
		await refused(k.granted(AGENTS, place, thing));
	});
});
