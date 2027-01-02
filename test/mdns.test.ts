import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { decode, encode } from "dns-packet";
import { announceLan, lanOrigin, lanSource, multicastSocket, type OpenMulticast } from "../src/discovery/mdns.ts";
import { searchPeers } from "../src/discovery/search.ts";

const service = "_pi-peers._tcp.local";
const announcement = { name: "An owner’s Pi", origin: "https://pi.example:8443" };
const time = 10;

function scripted() {
	const sent: Buffer[] = [];
	const ready = Promise.withResolvers<void>();
	const failure = Promise.withResolvers<Error>();
	let receive: ((packet: Buffer) => void) | undefined;
	const open: OpenMulticast = async (listener) => {
		receive = listener;
		return {
			async send(packet) {
				sent.push(packet);
				ready.resolve();
			},
			failure: failure.promise,
			async close() {
				receive = undefined;
			},
		};
	};
	return { open, sent, ready: ready.promise, receive: (packet: Buffer) => receive?.(packet), closed: () => !receive };
}

function question(name = service) {
	return encode({ type: "query", questions: [{ type: "PTR", name }] });
}

function replyFor(origin: string, instance: string) {
	const url = new URL(origin);
	return encode({
		type: "response",
		answers: [{ type: "PTR", name: service, data: instance, ttl: 120 }],
		additionals: [
			{ type: "SRV", name: instance, data: { port: Number(url.port || "443"), target: url.hostname }, ttl: 120 },
			{
				type: "TXT",
				name: instance,
				data: [Buffer.from(`origin=${origin}`), Buffer.from("name=Suggested Pi")],
				ttl: 120,
			},
		],
	});
}

function compressAnswerOwner(reply: Buffer, jumps: number): Buffer {
	const first = question().subarray(12);
	const header = Buffer.from(reply.subarray(0, 12));
	header.writeUInt16BE(jumps, 4);
	const parts = [header, first];
	let target = header.length;
	let next = target + first.length;
	for (let index = 1; index < jumps; index++) {
		const compressed = Buffer.from([0xc0 | (target >> 8), target & 0xff, 0, 12, 0, 1]);
		parts.push(compressed);
		target = next;
		next += compressed.length;
	}
	parts.push(Buffer.from([0xc0 | (target >> 8), target & 0xff]), reply.subarray(12 + first.length - 4));
	return Buffer.concat(parts);
}

async function collect(open: OpenMulticast, signal: AbortSignal = new AbortController().signal) {
	const candidates = [];
	for await (const found of lanSource(open, time).search({ signal })) candidates.push(found);
	return candidates;
}

it("D2 D3: a LAN search sends only a question for its service and abort closes the socket", async () => {
	const socket = scripted();
	const controller = new AbortController();
	assert.equal(socket.closed(), true);
	const search = collect(socket.open, controller.signal);
	await socket.ready;
	assert.deepEqual(socket.sent, [question()]);
	controller.abort();
	await assert.rejects(search, { name: "AbortError" });
	assert.equal(socket.closed(), true);
});

it("D3: a LAN search finds a peer that answers only the second question", async () => {
	const advertiser = scripted();
	const advertising = new AbortController();
	const running = announceLan(announcement, advertising.signal, advertiser.open);
	await advertiser.ready;
	const [answer] = advertiser.sent;
	advertising.abort();
	await running;
	assert.ok(answer);

	const socket = scripted();
	const open: OpenMulticast = async (receive) => {
		const opened = await socket.open(receive);
		return {
			...opened,
			async send(packet) {
				await opened.send(packet);
				if (socket.sent.length === 2) receive(answer);
			},
		};
	};
	const found = [];
	for await (const peer of lanSource(open).search({ signal: new AbortController().signal })) found.push(peer);
	assert.deepEqual(socket.sent, [question(), question()]);
	assert.deepEqual(found, [{ source: "lan", name: announcement.name, address: announcement.origin }]);
});

it("D3: an announcer publishes the HTTPS endpoint, answers only its service and sends a goodbye", async () => {
	const socket = scripted();
	const controller = new AbortController();
	const running = announceLan(announcement, controller.signal, socket.open);
	await socket.ready;
	await Promise.resolve();
	const [first] = socket.sent;
	assert.ok(first);
	const { answers, additionals } = decode(first);
	assert.equal(answers?.[0]?.name, service);
	assert.deepEqual(additionals?.find((record) => record.type === "SRV")?.data, {
		priority: 0,
		weight: 0,
		port: 8443,
		target: "pi.example",
	});
	const fields = additionals?.find((record) => record.type === "TXT")?.data;
	assert.deepEqual(fields, [
		Buffer.from("origin=https://pi.example:8443"),
		Buffer.from("versions=1"),
		Buffer.from(`name=${announcement.name}`),
	]);
	socket.receive(question("_other._tcp.local"));
	assert.equal(socket.sent.length, 1);
	socket.receive(question());
	assert.deepEqual(socket.sent, [first, first]);
	controller.abort();
	await running;
	const goodbye = socket.sent.at(-1);
	assert.ok(goodbye);
	const leaving = decode(goodbye);
	assert.ok(leaving.answers?.length && leaving.additionals?.length);
	assert.ok([...leaving.answers, ...leaving.additionals].every((record) => record.type !== "OPT" && record.ttl === 0));
	assert.equal(socket.closed(), true);
});

it("D2 D3: the browser discards oversized, truncated and malformed DNS and lists only consistent HTTPS records", async () => {
	const announcer = scripted();
	const controller = new AbortController();
	const running = announceLan(announcement, controller.signal, announcer.open);
	await announcer.ready;
	const [good] = announcer.sent;
	assert.ok(good);
	controller.abort();
	await running;
	const socket = scripted();
	const search = collect(socket.open);
	await socket.ready;
	const pointer = Buffer.from(good);
	pointer.writeUInt16BE(0xc00c, 12);
	const tooMany = Buffer.from(good);
	tooMany.writeUInt16BE(64, 6);
	const longName = Buffer.concat([
		good.subarray(0, 12),
		Buffer.from(`${String.fromCharCode(63)}${"a".repeat(63)}`.repeat(4)),
		good.subarray(12),
	]);
	const reply = decode(good);
	const txt = reply.additionals?.find((record) => record.type === "TXT");
	assert.ok(txt);
	for (const origin of ["http://pi.example:8443", "https://different.example:8443", "https://pi.example:443"]) {
		txt.data = [Buffer.from(`origin=${origin}`), Buffer.from("name=Wrong"), Buffer.from("versions=1")];
		socket.receive(encode(reply));
	}
	for (const packet of [
		Buffer.alloc(2000),
		good.subarray(0, -1),
		pointer,
		tooMany,
		longName,
		compressAnswerOwner(good, 17),
	]) {
		socket.receive(packet);
	}
	assert.deepEqual(await search, []);
	const valid = scripted();
	const browse = collect(valid.open);
	await valid.ready;
	const compressed = compressAnswerOwner(good, 16);
	valid.receive(compressed);
	valid.receive(compressed);
	assert.deepEqual(await browse, [{ source: "lan", name: announcement.name, address: announcement.origin }]);
});

it("D3: only the first configured HTTPS host can be announced", async () => {
	const relay = { kind: "relay", base: "https://relay.example", joinUrl: "https://relay.example/join" } as const;
	assert.equal(lanOrigin([relay]), "");
	assert.equal(lanOrigin([relay, { kind: "host", origin: announcement.origin }]), announcement.origin);
	const socket = scripted();
	await announceLan({ ...announcement, origin: "http://localhost:8080" }, new AbortController().signal, socket.open);
	assert.equal(socket.closed(), true);
	assert.deepEqual(socket.sent, []);
});

it("D2 D4: a LAN browser neither lists nor greets localhost names or IP literals", async (t) => {
	const origins = [
		"https://localhost",
		"https://pi.localhost",
		"https://127.0.0.1:8443",
		"https://10.0.0.1", // fleet-ident-ok: synthetic address specified in the regression case.
		"https://192.0.2.1",
		"https://[::1]",
		"https://[::ffff:a00:1]",
	];
	const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
	const socket = scripted();
	const search = searchPeers([lanSource(socket.open, time)]);
	await socket.ready;
	for (const [index, origin] of origins.entries()) socket.receive(replyFor(origin, `peer-${index}.${service}`));
	const result = await search;
	assert.deepEqual(
		{ addresses: result.candidates.map(({ address }) => address), greetings: fetch.mock.callCount() },
		{ addresses: [], greetings: 0 },
	);
	for (const origin of origins) assert.equal(lanOrigin([{ kind: "host", origin }]), "", origin);
});

it("D4: an answering LAN peer makes the list after 32 silent announcements", async (t) => {
	const answering = "https://answering.example";
	let active = 0;
	let peak = 0;
	const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
		active++;
		peak = Math.max(peak, active);
		await setImmediate();
		active--;
		return new URL(url).origin === answering
			? Response.json({ name: "Answering Pi", versions: [1] })
			: new Response(null, { status: 404 });
	});
	const socket = scripted();
	const search = searchPeers([lanSource(socket.open, time)]);
	await socket.ready;
	for (let index = 0; index < 32; index++) {
		socket.receive(replyFor(`https://silent-${index}.example`, `silent-${index}.${service}`));
	}
	socket.receive(replyFor("https://silent-0.example", `duplicate.${service}`));
	socket.receive(replyFor(answering, `answering.${service}`));
	const result = await search;
	assert.deepEqual(
		{
			greetings: fetch.mock.callCount(),
			peak,
			entries: result.candidates.length,
			first: result.candidates[0]?.name,
		},
		{ greetings: 33, peak: 8, entries: 32, first: "Answering Pi" },
	);
	assert.deepEqual(result.failures, []);
});

it("D5: a multicast failure leaves the other discovery sources available", async (t) => {
	const server = createServer((_req, res) => res.writeHead(404).end());
	server.listen(0, "127.0.0.1");
	t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
	await once(server, "listening");
	const listening = server.address();
	assert.ok(listening && typeof listening !== "string");
	const address = `http://127.0.0.1:${listening.port}`;
	const unavailable = lanSource(async () => {
		throw new Error("Multicast unavailable");
	});
	const other = {
		name: "other",
		title: "Other source",
		async *search() {
			yield { source: "other", name: "Another Pi", address };
		},
	};
	const result = await searchPeers([unavailable, other]);
	assert.deepEqual(result.failures, [{ source: "lan", title: "Local network", reason: "failed" }]);
	assert.deepEqual(result.candidates, [
		{ source: "other", title: "Other source", name: "Another Pi", address, greeted: false },
	]);
});

it("D3 D5: two processes discover each other over real loopback multicast", { timeout: 10_000 }, async (t) => {
	const worker = fork(new URL("./mdns-child.ts", import.meta.url), [], { execArgv: [] });
	const exited = once(worker, "exit");
	t.after(async () => {
		if (worker.connected) worker.disconnect();
		await exited;
	});
	const readMessage = async (): Promise<unknown> => {
		const [message] = await Promise.race([
			once(worker, "message"),
			exited.then(() => {
				throw new Error("The multicast child exited before replying");
			}),
		]);
		return message;
	};
	const ready = await readMessage();
	if (typeof ready === "object" && ready !== null && "refused" in ready) {
		t.skip(String(ready.refused));
		return;
	}
	assert.equal(ready, "ready");
	const open = multicastSocket({ group: "239.255.39.31", iface: "127.0.0.1" });
	const running = new AbortController();
	const parent = announceLan(announcement, running.signal, open);
	try {
		const childResult = readMessage();
		const [found] = await Promise.all([
			(async () => {
				const found = [];
				for await (const candidate of lanSource(open).search({ signal: running.signal })) found.push(candidate);
				return found;
			})(),
			childResult,
		]);
		assert.deepEqual(found, [{ source: "lan", name: "Child Pi", address: "https://child.example" }]);
		assert.deepEqual(await childResult, [{ source: "lan", name: announcement.name, address: announcement.origin }]);
	} finally {
		running.abort();
		await parent;
	}
});
