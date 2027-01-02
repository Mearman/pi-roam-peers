import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
	awaitWithContext,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	RequestInbox,
	sleep,
	type ThingId,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets, valueUnavailable } from "@earendil-works/pi-roam/v1/server/secrets";
import { owner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { newRecord, OutgoingStore } from "../src/caller/store.ts";
import { IncomingKind, OutgoingKind } from "../src/contract.ts";
import { parseAddress } from "../src/core/address.ts";
import { randomBytes, toBase64url } from "../src/core/bytes.ts";
import { encodeCode, type Offer } from "../src/core/code.ts";
import { DEFAULT_LIMITS } from "../src/core/limits.ts";
import { answerRedemption, beginRedemption, makePairingKey, readRedemption } from "../src/core/pairing.ts";
import { openRequest, readEnvelope, sealAnswer } from "../src/core/seal.ts";
import { readRequest } from "../src/core/wire.ts";
import { RecordsNotice } from "../src/notices.ts";
import { MARK_FILES, readMark } from "../src/receiver/mark.ts";
import { makeOffer } from "../src/receiver/offer.ts";
import { pluginCopy } from "./plugin-copy.ts";

async function caller(t: TestContext) {
	const copy = await pluginCopy();
	let server = await testServer({ plugins: [copy.path] }, context);
	t.after(async () => {
		await server.close(context);
		await copy.remove();
	});
	await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(thing, (id) => id !== "", within("the server's file vault", ctx));
	}, context);
	return {
		get server() {
			return server;
		},
		async restart() {
			server = await server.restart(context);
		},
	};
}

async function asOwner<T>(server: TestServer, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return server.host.root(run, context, { principal: await owner(server, context) });
}

async function makeLink(server: TestServer, workspace: WorkspaceId, name = "Lab") {
	return asOwner(server, async (ctx) => {
		const place = await ctx.get(Workspace, { workspace });
		assert.ok(place.makeThing);
		return (await place.makeThing({ kind: OutgoingKind.name, name, input: {} }, ctx)).thing;
	});
}

async function poll<T>(read: () => Promise<T | undefined>): Promise<T> {
	const stop = Date.now() + 10_000;
	for (;;) {
		const result = await read();
		if (result !== undefined) return result;
		assert.ok(Date.now() < stop, "the transition completed");
		await sleep(10, context);
	}
}

function stored(server: TestServer, thing: ThingId) {
	return server.host.root(async (ctx) => (await ctx.get(OutgoingStore, {})).read({ thing }, ctx), context);
}

async function receiver(t: TestContext) {
	const requests: string[] = [];
	const closeReasons: ("gone_back" | undefined)[] = [];
	const secrets: string[] = [];
	let closed = 0;
	let confirmations = 0;
	let redemptions = 0;
	let answer: ReturnType<typeof answerRedemption> | undefined;
	let holdClose = false;
	const pair = makePairingKey(randomBytes);
	const server = createServer(async (req, res) => {
		const chunks: Uint8Array[] = [];
		for await (const chunk of req) chunks.push(chunk);
		const raw = Buffer.concat(chunks).toString("utf8");
		const parsed: unknown = JSON.parse(raw);
		const envelope = readEnvelope(parsed);
		assert.equal(req.url, "/x/mearman.peers/v1");
		assert.equal(req.headers.cookie, undefined);
		assert.equal(raw.includes(code), false);
		assert.equal(raw.includes(toBase64url(offer.secret)), false);
		if (envelope.kind === "redemption") {
			requests.push(raw);
			answer ??= answerRedemption(
				{ ...offer, receiver: "Authenticated Lab", privateKey: pair.privateKey },
				readRedemption(offer, parsed),
				randomBytes,
				{ redeemedAt: Date.now(), revision: 0, versions: [1] },
			);
			redemptions++;
			if (redemptions === 1) {
				res.destroy();
			} else if (redemptions === 2) {
				const { box } = answer.answer;
				const first = box.startsWith("A") ? "B" : "A";
				res.end(JSON.stringify({ ...answer.answer, box: first + box.slice(1) }));
			} else {
				res.end(JSON.stringify(answer.answer));
			}
			return;
		}
		const linked = answer;
		assert.ok(linked);
		const { value, salt } = openRequest(linked.linkKey, parsed);
		const request = readRequest(value);
		const say = (reply: object) => {
			res.end(JSON.stringify(sealAnswer(linked.linkKey, linked.link, salt, { ...reply, terms })));
		};
		switch (request.op) {
			case "confirm":
				if (confirmations++ === 0) res.destroy();
				else say({ ok: true });
				break;
			case "close":
				closed++;
				closeReasons.push(request.reason);
				if (holdClose) res.destroy();
				else say({ ok: true, closed: true });
				break;
			case "start":
				assert.ok(holdClose, "only the unreachable-peer fixture sends a task");
				res.destroy();
				break;
			default:
				assert.fail("a forming link may only confirm or close");
		}
		// The key is generated by the scripted peer and used later to check for leaks.
		secrets.push(toBase64url(linked.linkKey));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	const at = server.address();
	assert.ok(at && typeof at !== "string");
	const offer: Offer = {
		id: randomBytes(16),
		secret: randomBytes(32),
		key: pair.publicKey,
		addresses: [parseAddress(`http://127.0.0.1:${at.port}`)],
		receiver: "Lab",
		limits: DEFAULT_LIMITS,
		lifeDays: 30,
		versions: [1],
		codeExpiresAt: Date.now() + 600_000,
	};
	const terms = { limits: DEFAULT_LIMITS, expiresAt: Date.now() + 600_000, revision: 1, versions: [1] };
	const code = encodeCode(offer);
	return {
		code,
		offer,
		requests,
		closeReasons,
		secrets,
		terms,
		get confirmations() {
			return confirmations;
		},
		get closed() {
			return closed;
		},
		setHoldClose(hold: boolean) {
			holdClose = hold;
		},
		formedLink(message: unknown) {
			answer = answerRedemption(
				{ ...offer, privateKey: pair.privateKey },
				readRedemption(offer, message),
				randomBytes,
				{ redeemedAt: Date.now(), revision: 0, versions: [1] },
			);
			return answer;
		},
	};
}

it("F3, F5, F6, F7 and V5: resumes the exact redemption and then the durable confirmation after restarts", async (t) => {
	const peer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const thing = await makeLink(live.server, workspace);
	await asOwner(live.server, async (ctx) => {
		const ref = await ctx.get(OutgoingKind.contract, { workspace, thing });
		assert.ok(ref.readCode && ref.redeem);
		assert.deepEqual(await ref.readCode({ code: peer.code }, ctx), {
			claimedName: "Lab",
			addresses: peer.offer.addresses.map(({ origin }) => origin),
			limits: DEFAULT_LIMITS,
			lifeDays: 30,
			codeExpiresAt: peer.offer.codeExpiresAt,
		});
		assert.equal((await stored(live.server, thing))?.progress.step, "new");
		assert.equal(peer.requests.length, 0);
		await ref.redeem({ code: peer.code }, ctx);
	});
	await poll(async () => (peer.requests.length > 0 ? true : undefined));
	const redemption = await stored(live.server, thing);
	assert.equal(redemption?.progress.step, "redeeming");
	await live.restart();
	await poll(async () => (peer.confirmations > 0 ? true : undefined));
	const pending = await stored(live.server, thing);
	assert.equal(pending?.progress.step, "confirm-pending");
	await live.restart();
	await asOwner(live.server, async (ctx) => {
		const ref = await ctx.get(OutgoingKind.contract, { workspace, thing });
		assert.ok(ref.link);
		const formed = await until(ref.link, (link) => link.state === "in-use", within("confirmed", ctx));
		assert.equal(formed?.state, "in-use");
		assert.ok(formed);
		assert.equal(formed.claimedName, "Authenticated Lab");
	});
	assert.equal(new Set(peer.requests).size, 1);
	assert.ok(peer.requests.length >= 3);
	const observed = JSON.stringify([redemption, pending, await stored(live.server, thing), live.server.errors]);
	for (const secret of [peer.code, toBase64url(peer.offer.secret), ...peer.secrets]) {
		assert.equal(observed.includes(secret), false);
	}
	assert.deepEqual(live.server.errors, []);
});

async function seedKey(
	server: TestServer,
	peer: Awaited<ReturnType<typeof receiver>>,
	workspace: WorkspaceId,
	thing: ThingId,
	step: "key-stored" | "confirm-pending" | "formed",
	version = 1,
) {
	const redemption = beginRedemption(peer.offer, randomBytes, "Caller");
	const answer = peer.formedLink(redemption.message);
	const token = await server.host.root(async (ctx) => {
		const token = await (await ctx.get(Secrets, {})).put({ thing, value: answer.linkKey }, ctx);
		await (await ctx.get(OutgoingStore, {})).write(
			{
				row: {
					...newRecord(thing, workspace),
					run: randomUUID(),
					progress: {
						step,
						token,
						version,
						link: toBase64url(answer.link),
						lastAddress: peer.offer.addresses[0]!.origin,
						lastAnswerAt: Date.now(),
						remoteTerms: peer.terms,
						terms: {
							claimedName: peer.offer.receiver,
							addresses: peer.offer.addresses.map(({ origin }) => origin),
							limits: peer.offer.limits,
							lifeDays: peer.offer.lifeDays,
						},
					},
				},
				start: false,
			},
			ctx,
		);
		return token;
	}, context);
	return { key: toBase64url(answer.linkKey), token };
}

it("F5: restarts after the link key was stored and records confirmation pending before asking", async (t) => {
	const peer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const thing = await makeLink(live.server, workspace);
	await seedKey(live.server, peer, workspace, thing, "key-stored");
	assert.equal(peer.confirmations, 0);
	await live.restart();
	await poll(async () => (peer.confirmations > 0 ? true : undefined));
	assert.equal((await stored(live.server, thing))?.progress.step, "confirm-pending");
	await poll(async () => ((await stored(live.server, thing))?.progress.step === "formed" ? true : undefined));
	assert.equal(peer.requests.length, 0);
	assert.deepEqual(live.server.errors, []);
});

for (const { step, settle } of [
	{ step: "key-stored", settle: "forget" },
	{ step: "confirm-pending", settle: "answer" },
	{ step: "confirm-pending", settle: "expire" },
] as const) {
	it(`L10 and F5: removing the place while ${step} settles by ${settle}`, async (t) => {
		const peer = await receiver(t);
		const live = await caller(t);
		const { workspace } = await asOwner(live.server, async (ctx) => {
			const top = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
			assert.ok(top.makeWorkspace);
			return top.makeWorkspace({ kind: Project.name, name: "Caller", input: { folder: live.server.home } }, ctx);
		});
		const thing = await makeLink(live.server, workspace);
		const { key, token } = await seedKey(live.server, peer, workspace, thing, step);
		peer.setHoldClose(true);
		await asOwner(live.server, async (ctx) => {
			const top = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
			assert.ok(top.removeWorkspace);
			await top.removeWorkspace({ workspace }, ctx);
		});
		if (step === "key-stored") {
			await poll(async () => ((await stored(live.server, thing)) === null ? true : undefined));
			assert.equal(peer.closed, 0);
		} else {
			await poll(async () => (peer.closed > 0 ? true : undefined));
			const closing = await stored(live.server, thing);
			assert.equal(closing?.progress.step, "closing");
			assert.ok(closing.progress.forgetAt);
			assert.ok(closing.progress.forgetAt > Date.now());
			assert.ok("sealed" in closing.progress.key);
			assert.equal(JSON.stringify(closing).includes(key), false);
			if (settle === "expire") {
				const before = peer.closed;
				await live.server.host.root(async (ctx) => {
					const progress = closing.progress;
					assert.equal(progress.step, "closing");
					await (await ctx.get(OutgoingStore, {})).write(
						{
							row: { ...closing, run: randomUUID(), progress: { ...progress, forgetAt: Date.now() - 1 } },
							start: true,
						},
						ctx,
					);
				}, context);
				await poll(async () => ((await stored(live.server, thing)) === null ? true : undefined));
				assert.equal(peer.closed, before);
			} else {
				peer.setHoldClose(false);
				await live.restart();
				const ended = await poll(async () => {
					const row = await stored(live.server, thing);
					return row?.progress.step === "closed" ? row.progress : undefined;
				});
				assert.equal(ended.confirmed, true);
				assert.equal(ended.forgetAt, closing.progress.forgetAt);
			}
		}
		await poll(async () =>
			live.server.host.root(async (ctx) => {
				const secrets = await ctx.get(Secrets, {});
				try {
					const key = await secrets.get({ thing, token }, ctx);
					key.fill(0);
					return undefined;
				} catch (error) {
					if (!valueUnavailable(error)) throw error;
					return true;
				}
			}, context),
		);
		assert.equal(peer.confirmations, 0);
		assert.deepEqual(live.server.errors, []);
	});
}

it("F5, F6 and L8: real incoming and outgoing links form and close through Pi's HTTP route", async (t) => {
	const { server } = await caller(t);
	const workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const outgoing = await makeLink(server, workspace);
	await asOwner(server, async (ctx) => {
		const place = await ctx.get(Workspace, { workspace });
		assert.ok(place.makeThing);
		const { thing: incoming } = await place.makeThing(
			{
				kind: IncomingKind.name,
				name: "Incoming peer",
				input: { limits: DEFAULT_LIMITS, lifeDays: 2 },
			},
			ctx,
		);
		const receiver = await ctx.get(IncomingKind.contract, { workspace, thing: incoming });
		const caller = await ctx.get(OutgoingKind.contract, { workspace, thing: outgoing });
		assert.ok(receiver.offer && receiver.link);
		assert.ok(caller.redeem && caller.close && caller.link);
		const { code } = await receiver.offer({}, ctx);
		await caller.redeem({ code }, ctx);
		await Promise.all([
			until(receiver.link, (link) => link.state === "in-use", within("the incoming link in use", ctx)),
			until(caller.link, (link) => link.state === "in-use", within("the outgoing link in use", ctx)),
		]);
		await caller.close(ctx);
		await Promise.all([
			until(
				receiver.link,
				(link) => link.state === "ended" && link.why === "closed",
				within("the incoming link ended", ctx),
			),
			until(
				caller.link,
				(link) => link.state === "closed" && link.confirmed,
				within("the outgoing link closed", ctx),
			),
		]);
	});
	assert.deepEqual(server.errors, []);
});

it("L8: giving up an unreachable close ends its retries", async (t) => {
	const peer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const thing = await makeLink(live.server, workspace);
	await seedKey(live.server, peer, workspace, thing, "formed");
	peer.setHoldClose(true);
	await asOwner(live.server, async (ctx) => {
		const ref = await ctx.get(OutgoingKind.contract, { thing, workspace });
		assert.ok(ref.close && ref.giveUp && ref.link);
		await ref.close(ctx);
		await poll(async () => (peer.closed > 0 ? true : undefined));
		await ref.giveUp(ctx);
		const closed = await until(ref.link, (link) => link.state === "closed", within("the closing given up", ctx));
		assert.equal(closed.state === "closed" && closed.confirmed, false);
	});
	const closed = await stored(live.server, thing);
	assert.equal(closed?.progress.step, "closed");
});

it("Q8: a stored caller version that Pi no longer speaks ends at startup", async (t) => {
	const peer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const thing = await makeLink(live.server, workspace);
	await seedKey(live.server, peer, workspace, thing, "formed", 2);
	await live.restart();
	const closed = await poll(async () => {
		const row = await stored(live.server, thing);
		return row?.progress.step === "closed" ? row.progress : undefined;
	});
	assert.equal(closed.why, "version");
	assert.equal(closed.confirmed, false);
	assert.equal(peer.confirmations + peer.closed, 0);
});

it("R2: an outgoing link carries the restored-records reason when it closes", async (t) => {
	const peer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const thing = await makeLink(live.server, workspace);
	await seedKey(live.server, peer, workspace, thing, "formed");
	await live.server.host.root(async (ctx) => {
		const store = await ctx.get(OutgoingStore, {});
		assert.equal(await store.endLink({ thing, end: { kind: "close", why: "gone-back" } }, ctx), true);
	}, context);
	const closed = await poll(async () => {
		const row = await stored(live.server, thing);
		return row?.progress.step === "closed" ? row.progress : undefined;
	});
	assert.equal(closed.why, "gone-back");
	assert.equal(closed.confirmed, true);
	assert.deepEqual(peer.closeReasons, ["gone_back"]);
});

it("D1 D4: formation needs a code and tries the accepted address after the code's own addresses", async (t) => {
	const { server } = await caller(t);
	const thing = await makeLink(server, PI_WORKSPACE);
	const seen: string[] = [];
	const complete = Promise.withResolvers<void>();
	const origins = await Promise.all(
		["code", "additional"].map(async (label) => {
			const peer = createServer((req, res) => {
				assert.equal(req.method, "POST");
				seen.push(label);
				res.writeHead(404).end();
				if (seen.length === 2) complete.resolve();
			});
			await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
			t.after(() => {
				peer.closeAllConnections();
				return new Promise<void>((resolve) => peer.close(() => resolve()));
			});
			const socket = peer.address();
			assert.ok(socket && typeof socket === "object");
			return `http://127.0.0.1:${socket.port}`;
		}),
	);
	const [codeOrigin, address] = origins;
	assert.ok(codeOrigin && address);
	const { code, offer, privateKey } = makeOffer({
		receiver: "Test Pi",
		origins: [codeOrigin],
		limits: DEFAULT_LIMITS,
		lifeDays: 30,
		now: Date.now(),
	});
	offer.secret.fill(0);
	privateKey.fill(0);
	await asOwner(server, async (ctx) => {
		const link = await ctx.get(OutgoingKind.contract, { thing, workspace: PI_WORKSPACE });
		assert.ok(link.redeem && link.readCode);
		await assert.rejects(link.redeem({ code: "pirp1.bad", address }, ctx), { code: "invalid" });
		assert.deepEqual((await link.readCode({ code }, ctx)).addresses, [codeOrigin]);
		assert.deepEqual(seen, []);
		await link.redeem({ code, address }, ctx);
		await awaitWithContext(complete.promise, within("both redemption addresses", ctx));
	});
	assert.deepEqual(seen.slice(0, 2), ["code", "additional"]);
});

it("R1: an ahead store catches up its mark after a crash without ending the link", async (t) => {
	const peer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const thing = await makeLink(live.server, workspace);
	const path = join(live.server.dataDir, MARK_FILES.outgoing);
	const previous = await readMark(path);
	assert.ok(previous);
	await seedKey(live.server, peer, workspace, thing, "formed");
	const current = await readMark(path);
	assert.ok(current !== undefined && current.name === previous.name && current.count > previous.count);
	await live.server.stop(context);
	await writeFile(path, JSON.stringify(previous));
	await live.restart();
	assert.equal((await stored(live.server, thing))?.progress.step, "formed");
	const repaired = await readMark(path);
	assert.ok(repaired !== undefined && repaired.name === current.name && repaired.count >= current.count);
	assert.equal(peer.closed, 0);
});

it("R1: a missing mark makes open tasks Lost and retries the closing after two further starts", async (t) => {
	const peer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const thing = await makeLink(live.server, workspace);
	await seedKey(live.server, peer, workspace, thing, "formed");
	peer.setHoldClose(true);
	const task = randomUUID();
	await asOwner(live.server, async (ctx) => {
		const link = await ctx.get(OutgoingKind.contract, { thing, workspace });
		assert.ok(link.start);
		await link.start({ task, text: "Pending work" }, ctx);
	});
	const path = join(live.server.dataDir, MARK_FILES.outgoing);
	const marker = await readMark(path);
	assert.ok(marker);
	await live.server.stop(context);
	await rm(path);
	for (let boot = 0; boot < 3; boot++) {
		const before = peer.closed;
		await live.restart();
		const row = await stored(live.server, thing);
		assert.equal(row?.progress.step, "closing");
		assert.equal(row.progress.why, "restored");
		await asOwner(live.server, async (ctx) => {
			const link = await ctx.get(OutgoingKind.contract, { thing, workspace });
			assert.ok(link.tasks);
			const tasks = await until(
				link.tasks,
				(items) => items.rows.some((item) => item.task === task),
				within("task list", ctx),
			);
			assert.equal(tasks.rows.find((item) => item.task === task)?.state, "lost");
		});
		await poll(async () => (peer.closed > before ? true : undefined));
		assert.notEqual((await readMark(path))?.name, marker.name);
		await poll(() =>
			asOwner(live.server, async (ctx) => {
				const inbox = await ctx.get(RequestInbox, {});
				const { rows } = await inbox.page({ limit: 20, closed: false }, ctx);
				const notices = rows.filter(({ type }) => type === RecordsNotice.name);
				if (notices.length === 0) return undefined;
				assert.equal(notices.length, 1);
				assert.match(notices[0]?.description ?? "", /1 Linked Pis link ended.*Lab/s);
				return true;
			}),
		);
	}
	peer.setHoldClose(false);
	const closed = await poll(async () => {
		const row = await stored(live.server, thing);
		return row?.progress.step === "closed" ? row.progress : undefined;
	});
	assert.equal(closed.why, "restored");
	assert.equal(closed.confirmed, true);
});

it("R1: removing a mark a second time ends links formed since the first restore", async (t) => {
	const oldPeer = await receiver(t);
	const newPeer = await receiver(t);
	const live = await caller(t);
	const workspace = await live.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const oldLink = await makeLink(live.server, workspace);
	await seedKey(live.server, oldPeer, workspace, oldLink, "formed");
	await live.server.stop(context);
	const incomingMark = join(live.server.dataDir, MARK_FILES.incoming);
	await Promise.all([rm(incomingMark), rm(join(live.server.dataDir, MARK_FILES.outgoing))]);
	await live.restart();
	await poll(async () => ((await stored(live.server, oldLink))?.progress.step === "closed" ? true : undefined));

	const newLink = await makeLink(live.server, workspace, "Another lab");
	await seedKey(live.server, newPeer, workspace, newLink, "formed");
	await live.server.stop(context);
	await rm(incomingMark);
	await live.restart();
	const closed = await poll(async () => {
		const row = await stored(live.server, newLink);
		return row?.progress.step === "closed" ? row.progress : undefined;
	});
	assert.equal(closed.why, "restored");
	assert.ok(newPeer.closed > 0);
});
