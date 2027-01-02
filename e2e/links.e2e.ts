import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
	PI_WORKSPACE,
	type ThingId,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { DEFAULT_LIMITS, IncomingKind, type IncomingLink, OutgoingKind, type OutgoingLink } from "../src/contract.ts";
import { type ScriptedModel, scriptedModel } from "./model.ts";
import { asOwner } from "./owner.ts";
import { type NetworkProxy, proxy } from "./proxy.ts";
import { type PiServer, startServer } from "./server.ts";

// Allows for the retry intervals after two lost answers, plus the owner's round trips.
const TRANSITION_MS = 30_000;
const PEER_ROUTE = "/x/mearman.peers/v1";

async function project(server: PiServer, name: string): Promise<WorkspaceId> {
	return asOwner(server, async (ctx) => {
		const { makeWorkspace } = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		assert.ok(makeWorkspace);
		const { workspace } = await makeWorkspace(
			{ kind: Project.name, name, input: { folder: server.workFolder } },
			ctx,
		);
		return workspace;
	});
}

describe("links between two Pi Roam servers", () => {
	let model: ScriptedModel | undefined;
	let receiver: PiServer;
	let caller: PiServer;
	let receivingPlace: WorkspaceId;
	let callingPlace: WorkspaceId;
	let between: NetworkProxy | undefined;
	const servers: PiServer[] = [];

	before(async () => {
		const scripted = await scriptedModel();
		model = scripted;
		const start = async (name: string): Promise<PiServer> => {
			const server = await startServer({ name, model: scripted });
			servers.push(server);
			return server;
		};
		const [incoming, outgoing] = await Promise.allSettled([start("receiver"), start("caller")]);
		if (incoming.status === "rejected") throw incoming.reason;
		if (outgoing.status === "rejected") throw outgoing.reason;
		receiver = incoming.value;
		caller = outgoing.value;
		between = await proxy(receiver.origin);
		await receiver.advertiseProxy(between.origin);
		[receivingPlace, callingPlace] = await Promise.all([project(receiver, "Receiving"), project(caller, "Calling")]);
	});

	after(async () => {
		const stopped = await Promise.allSettled([
			...servers.map((server) => server.stop()),
			between?.close(),
			model?.close(),
		]);
		const failed = stopped.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
		if (failed.length > 0) throw new AggregateError(failed, "a test fixture did not stop");
	});

	function network(): NetworkProxy {
		assert.ok(between);
		return between;
	}

	function incomingState(thing: ThingId, done: (link: IncomingLink) => boolean = () => true): Promise<IncomingLink> {
		return asOwner(receiver, async (ctx) => {
			const { link } = await ctx.get(IncomingKind.contract, { workspace: receivingPlace, thing });
			assert.ok(link);
			return until(link, done, withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx));
		});
	}

	function outgoingState(thing: ThingId, done: (link: OutgoingLink) => boolean = () => true): Promise<OutgoingLink> {
		return asOwner(caller, async (ctx) => {
			const { link } = await ctx.get(OutgoingKind.contract, { workspace: callingPlace, thing });
			assert.ok(link);
			return until(link, done, withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx));
		});
	}

	function localLinks(
		server: PiServer,
		workspace: WorkspaceId,
		kind: typeof IncomingKind.name | typeof OutgoingKind.name,
	) {
		return asOwner(server, async (ctx) => {
			const { list } = await ctx.get(ThingsList, { workspace, kind, from: "here" });
			assert.ok(list);
			const { rows } = await until(list, () => true, ctx);
			return rows.map(({ thing }) => thing);
		});
	}

	function offer(name: string): Promise<{ thing: ThingId; code: string }> {
		return asOwner(receiver, async (ctx) => {
			const { makeThing } = await ctx.get(Workspace, { workspace: receivingPlace });
			assert.ok(makeThing);
			const { thing } = await makeThing(
				{ kind: IncomingKind.name, name, input: { limits: DEFAULT_LIMITS, lifeDays: 2 } },
				ctx,
			);
			const incoming = await ctx.get(IncomingKind.contract, { workspace: receivingPlace, thing });
			assert.ok(incoming.offer);
			const { code } = await incoming.offer({}, ctx);
			return { thing, code };
		});
	}

	function redeem(name: string, code: string): Promise<ThingId> {
		const proxy = network();
		return asOwner(caller, async (ctx) => {
			const { makeThing } = await ctx.get(Workspace, { workspace: callingPlace });
			assert.ok(makeThing);
			const { thing } = await makeThing({ kind: OutgoingKind.name, name, input: {} }, ctx);
			const outgoing = await ctx.get(OutgoingKind.contract, { workspace: callingPlace, thing });
			assert.ok(outgoing.readCode && outgoing.redeem && outgoing.setAddresses);
			const { addresses } = await outgoing.readCode({ code }, ctx);
			assert.equal(addresses[0], proxy.origin, "the offer advertises the proxy before Pi's direct listener");
			const release = proxy.hold();
			try {
				await outgoing.redeem({ code }, ctx);
				// Discard the direct fallback before releasing traffic, so every answer goes through the proxy.
				await outgoing.setAddresses({ addresses: [proxy.origin] }, ctx);
			} finally {
				release();
			}
			return thing;
		});
	}

	async function form(name: string) {
		const { thing: incoming, code } = await offer(name);
		assert.equal((await incomingState(incoming)).state, "offered");
		const outgoing = await redeem(name, code);
		const [received, called] = await Promise.all([
			incomingState(incoming, (link) => link.state === "in-use"),
			outgoingState(outgoing, (link) => link.state === "in-use"),
		]);
		assert.ok(received.state === "in-use" && called.state === "in-use");
		assert.equal(called.expiresAt, received.expiresAt);
		assert.deepEqual(called.limits, received.limits);
		return { incoming, outgoing, code };
	}

	function close(thing: ThingId): Promise<null> {
		return asOwner(caller, async (ctx) => {
			const { close } = await ctx.get(OutgoingKind.contract, { workspace: callingPlace, thing });
			assert.ok(close);
			return close(ctx);
		});
	}

	it("F1, L1: one offer forms an in-use link in one direction", async () => {
		const { incoming, outgoing } = await form("One-way link");
		assert.deepEqual(await localLinks(receiver, receivingPlace, IncomingKind.name), [incoming]);
		assert.deepEqual(await localLinks(caller, callingPlace, OutgoingKind.name), [outgoing]);
		assert.deepEqual(await localLinks(receiver, receivingPlace, OutgoingKind.name), []);
		assert.deepEqual(await localLinks(caller, callingPlace, IncomingKind.name), []);
	});

	it("F5: two lost redemption answers still produce one link", async () => {
		const proxy = network();
		const seen = proxy.seen().length;
		const previous = await localLinks(receiver, receivingPlace, IncomingKind.name);
		proxy.dropAnswers(2);
		const { incoming } = await form("Lost redemption answers");
		const dropped = proxy
			.seen()
			.slice(seen)
			.filter((entry) => entry.dropped);
		assert.deepEqual(
			dropped,
			Array.from({ length: 2 }, () => ({ method: "POST", path: PEER_ROUTE, status: 200, dropped: true })),
		);
		const linked = await localLinks(receiver, receivingPlace, IncomingKind.name);
		assert.deepEqual(
			linked.filter((thing) => !previous.includes(thing)),
			[incoming],
		);
	});

	it("F5: a second redemption of the same code is refused", async () => {
		const { incoming, outgoing, code } = await form("Single-use offer");
		const second = await redeem("Second redemption", code);
		// F5 treats a refusal as no authenticated answer and keeps forming until its deadline.
		await outgoingState(second, (link) => link.state === "forming" && link.reachability.reason === "not-this-server");
		assert.equal((await incomingState(incoming)).state, "in-use");
		assert.equal((await outgoingState(outgoing)).state, "in-use");
		await close(second);
	});

	it("L7: the receiver's revocation is seen on the caller's next request", async () => {
		const { incoming, outgoing } = await form("Receiver revokes");
		await asOwner(receiver, async (ctx) => {
			const { revoke } = await ctx.get(IncomingKind.contract, { workspace: receivingPlace, thing: incoming });
			assert.ok(revoke);
			await revoke(ctx);
		});
		const revoked = await incomingState(incoming);
		assert.ok(revoked.state === "ended");
		assert.equal(revoked.why, "revoked");
		assert.equal(revoked.callerTold, false);
		assert.equal((await outgoingState(outgoing)).state, "in-use");

		await close(outgoing);

		await outgoingState(outgoing, (link) => link.state === "revoked");
		await incomingState(incoming, (link) => link.state === "ended" && link.why === "revoked" && link.callerTold);
	});

	it("L8: the caller's close stays unconfirmed across a cut and completes after repair", async () => {
		const { incoming, outgoing } = await form("Caller closes");
		const proxy = network();
		const beforeCut = proxy.seen().length;
		proxy.cut();
		try {
			await close(outgoing);
			await outgoingState(
				outgoing,
				(link) => link.state === "closing" && link.reachability.reason === "no-connection",
			);
			assert.equal((await incomingState(incoming)).state, "in-use");
			assert.equal(proxy.seen().length, beforeCut);
		} finally {
			proxy.mend();
		}

		await outgoingState(outgoing, (link) => link.state === "closed" && link.confirmed);
		await incomingState(incoming, (link) => link.state === "ended" && link.why === "closed");
	});

	it("F5: both servers retain the formed link after kill -9", async () => {
		const { incoming, outgoing } = await form("Survives a crash");
		const [previousIncoming, previousOutgoing] = await Promise.all([
			incomingState(incoming),
			outgoingState(outgoing),
		]);
		const restarted = await Promise.allSettled([receiver.kill9(), caller.kill9()]);
		for (const result of restarted) {
			if (result.status === "rejected") throw result.reason;
		}
		assert.deepEqual(await incomingState(incoming), previousIncoming);
		assert.deepEqual(await outgoingState(outgoing), previousOutgoing);

		// Both sides can still use the recorded link to complete an authenticated close.
		await close(outgoing);
		await outgoingState(outgoing, (link) => link.state === "closed" && link.confirmed);
		await incomingState(incoming, (link) => link.state === "ended" && link.why === "closed");
	});
});
