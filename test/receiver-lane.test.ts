import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { markedBlock } from "../blocks.ts";
import { randomBytes } from "../core/bytes.ts";
import { decodeCode } from "../core/code.ts";
import { beginRedemption, finishRedemption } from "../core/pairing.ts";
import { openAnswer, sealRequest } from "../core/seal.ts";
import { type Answer, type Report, type Request, readAnswer } from "../core/wire.ts";
import type { LaneBoundary } from "../receiver/lane.ts";
import { pluginCopy } from "./plugin-copy.ts";

type Peer = ReturnType<typeof finishRedemption> & { thing: string };
type Command = {
	op: string;
	thing?: string;
	task?: string;
	person?: string;
	input?: string;
	other?: boolean;
	followUps?: boolean;
	holdFirst?: boolean;
	advance?: number;
};
type Cut = { at: LaneBoundary; occurrence?: number; pause?: boolean; serverOnly?: boolean };
let plugin: Awaited<ReturnType<typeof pluginCopy>>;
const cleanup = new Map<string, Set<() => Promise<void>>>();

before(async () => {
	plugin = await pluginCopy();
	const entry = join(plugin.path, "server.ts");
	const source = await readFile(entry, "utf8");
	const call = "serveReceiverRequests(host, serveReceiverRoute(host), undefined, onward)";
	assert.ok(source.includes(call));
	await writeFile(
		entry,
		`import { testBoundary } from "./test-boundary.ts";\n${source.replace(call, call.replace("undefined", "testBoundary"))}`,
	);
	await writeFile(
		join(plugin.path, "test-boundary.ts"),
		`
import { once } from "node:events";
import type { LaneHook } from "./receiver/lane.ts";
let hits = 0;
export const testBoundary: LaneHook = async (boundary) => {
	if (boundary !== process.env.PEERS_TEST_CUT) return;
	hits++;
	process.send?.({ boundary, hits });
	if (process.env.PEERS_TEST_OCCURRENCE !== "0" && hits !== Number(process.env.PEERS_TEST_OCCURRENCE)) return;
	if (process.env.PEERS_TEST_PAUSE === "true") {
		for (;;) {
			const [message] = await once(process, "message");
			if (message === "continue") return;
			if (message === "crash") break;
		}
	}
	if (process.env.PEERS_TEST_SERVER_ONLY === "true") process.kill(process.pid, "SIGKILL");
	else if (!process.emit("peers-test-crash")) throw new Error("The receiver crash fixture is not registered");
};
`,
	);
});
after(async () => plugin?.remove());

async function fixture(t: TestContext, cut?: Cut, same?: { dataDir: string; root: string }) {
	const root = same?.root ?? (await mkdtemp(join(tmpdir(), "w16-")));
	if (same === undefined) {
		cleanup.set(root, new Set());
		t.after(async () => {
			for (const close of cleanup.get(root) ?? []) await close();
			cleanup.delete(root);
			await rm(root, { recursive: true, force: true });
		});
	}
	const args = [plugin.path];
	if (same !== undefined) args.push(same.dataDir);
	const child = fork(fileURLToPath(new URL("./receiver-lane-server.ts", import.meta.url)), args, {
		execArgv: ["--disable-warning=ExperimentalWarning", "--import", "@earendil-works/pi-roam/v1/testing/register"],
		env: {
			...process.env,
			TMPDIR: root,
			PEERS_TEST_CUT: cut?.at ?? "",
			PEERS_TEST_OCCURRENCE: String(cut?.occurrence ?? 1),
			PEERS_TEST_PAUSE: String(cut?.pause ?? false),
			PEERS_TEST_SERVER_ONLY: String(cut?.serverOnly ?? false),
		},
		stdio: ["ignore", "ignore", "pipe", "ipc"],
	});
	let stderr = "";
	child.stderr?.on("data", (text: Buffer) => {
		stderr += text.toString();
	});
	const exiting = once(child, "exit");
	void exiting.catch(() => {});
	cleanup.get(root)?.add(async () => {
		if (child.connected) child.send("close");
		await exiting;
	});
	t.signal.addEventListener(
		"abort",
		() => {
			if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
				process.kill(-child.pid, "SIGKILL");
			}
		},
		{ once: true },
	);

	const ready = Promise.withResolvers<{ port: number; dataDir: string }>();
	const cuts = new Map<number, PromiseWithResolvers<void>>();
	const pending = new Map<string, PromiseWithResolvers<unknown>>();
	let lastCut = 0;
	const whenCut = (hits = 1) => {
		let seen = cuts.get(hits);
		if (seen === undefined) {
			seen = Promise.withResolvers<void>();
			cuts.set(hits, seen);
		}
		return seen;
	};
	child.on("message", (message: unknown) => {
		assert.ok(message !== null && typeof message === "object");
		if (
			"port" in message &&
			typeof message.port === "number" &&
			"dataDir" in message &&
			typeof message.dataDir === "string"
		) {
			ready.resolve({ port: message.port, dataDir: message.dataDir });
		}
		if ("hits" in message && typeof message.hits === "number") {
			lastCut = message.hits;
			whenCut(lastCut).resolve();
		}
		if ("id" in message && typeof message.id === "string") {
			const waiting = pending.get(message.id);
			assert.ok(waiting);
			pending.delete(message.id);
			if ("error" in message) waiting.reject(new Error(String(message.error)));
			else if ("result" in message) waiting.resolve(message.result);
		}
	});
	void exiting.then(() => {
		const error = new Error(`The receiver process exited\n${stderr}`);
		ready.reject(error);
		for (const waiting of pending.values()) waiting.reject(error);
	});
	const { port, dataDir } = await ready.promise;
	const post = (body: unknown) =>
		fetch(`http://127.0.0.1:${port}/x/mearman.peers/v1`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			signal: t.signal,
		});
	async function call(command: Command): Promise<unknown> {
		const id = randomUUID();
		const answer = Promise.withResolvers<unknown>();
		pending.set(id, answer);
		child.send({ ...command, id });
		return answer.promise;
	}
	async function request<Op extends Request["op"]>(peer: Peer, body: Request & { op: Op }): Promise<Answer<Op>> {
		const { message, salt } = sealRequest(peer.linkKey, peer.link, body);
		const response = await post(message);
		const text = await response.text();
		assert.equal(response.status, 200, text);
		const parsed: unknown = JSON.parse(text);
		return readAnswer(body.op, openAnswer(peer.linkKey, peer.link, salt, parsed));
	}
	return {
		root,
		dataDir,
		call,
		post,
		request,
		exiting,
		untilCut: (hits = 1) => untilBoundary(whenCut(hits).promise, `${cut?.at} ${hits}`),
		nextCut: () => untilBoundary(whenCut(lastCut + 1).promise, `next ${cut?.at}`),
		resume: () => child.send("continue"),
		crash: () => child.send("crash"),
		diagnostics: () => stderr,
	};
}

async function untilBoundary<T>(reached: Promise<T>, boundary: string): Promise<T> {
	const signal = AbortSignal.timeout(18_000);
	const waiting = Promise.withResolvers<never>();
	const timedOut = () => waiting.reject(new Error(`The process did not reach ${boundary}`));
	signal.addEventListener("abort", timedOut);
	try {
		return await Promise.race([reached, waiting.promise]);
	} finally {
		signal.removeEventListener("abort", timedOut);
	}
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function peers(server: Fixture, options: Pick<Command, "other" | "followUps" | "holdFirst"> = {}) {
	const setup = await server.call({ op: "setup", ...options });
	assert.ok(setup !== null && typeof setup === "object" && "links" in setup && Array.isArray(setup.links));
	assert.ok("person" in setup && typeof setup.person === "string");
	const links = await Promise.all(
		setup.links.map(async (item: unknown) => {
			assert.ok(item !== null && typeof item === "object" && "code" in item && typeof item.code === "string");
			assert.ok("thing" in item && typeof item.thing === "string");
			const begun = beginRedemption(decodeCode(item.code), randomBytes, "Linked workshop");
			const response = await server.post(begun.message);
			assert.equal(response.status, 200);
			const linked = { ...finishRedemption(begun.state, await response.json()), thing: item.thing };
			assert.equal((await server.request(linked, { op: "confirm" })).ok, true);
			return linked;
		}),
	);
	const [first, second] = links;
	assert.ok(first && second);
	return { first, second, person: setup.person };
}

function start(text = "First input", crossed = 1) {
	return { op: "start", task: randomUUID(), crossed, asker: "Ada", text } satisfies Request;
}

function follow(task: string) {
	return { op: "input", task, input: randomUUID(), text: "Follow-up input" } satisfies Request;
}

async function reports(server: Fixture, peer: Peer, complete: (reports: Report[]) => boolean): Promise<Report[]> {
	const found: Report[] = [];
	for (let page = 0; page < 15; page++) {
		const last = found.at(-1);
		const result = await server.request(peer, {
			op: "reports",
			wait: 1000,
			after: last === undefined ? undefined : { number: last.number, id: last.id },
		});
		assert.ok(result.ok, JSON.stringify(result));
		found.push(...result.reports);
		if (complete(found)) {
			assert.deepEqual(
				found.map(({ number }) => number),
				found.map((_, index) => index + 1),
			);
			assert.equal(new Set(found.map(({ id }) => id)).size, found.length);
			return found;
		}
		if (found.some(({ kind }) => kind === "failed")) break;
	}
	throw new Error(`The expected reports did not arrive: ${JSON.stringify(found)}
${server.diagnostics()}`);
}

async function inspect(server: Fixture, peer: Peer, task: string) {
	const found = await server.call({ op: "inspect", thing: peer.thing, task });
	assert.ok(found !== null && typeof found === "object" && "session" in found && typeof found.session === "string");
	assert.ok("name" in found && typeof found.name === "string");
	assert.ok("inputs" in found && Array.isArray(found.inputs));
	return {
		session: found.session,
		name: found.name,
		inputs: found.inputs.map((input: unknown) => JSON.stringify(input)),
	};
}

const CRASHES: readonly Cut[] = [
	{ at: "start" },
	{ at: "making-session" },
	{ at: "session-created" },
	{ at: "session-made" },
	{ at: "placing" },
	{ at: "before-send" },
	{ at: "sent" },
	{ at: "placed" },
	{ at: "before-outcome" },
	{ at: "came-to-rest" },
	{ at: "input" },
	{ at: "placing", occurrence: 2 },
	{ at: "sent", occurrence: 2 },
	{ at: "before-outcome", occurrence: 2 },
];

for (const cut of CRASHES) {
	it(`T4 T7 T8 T12 V3 recovers after SIGKILL at ${cut.at} ${cut.occurrence ?? 1}`, async (t) => {
		const first = await fixture(t, cut);
		const { first: peer } = await peers(first);
		const request = start();
		const input = follow(request.task);
		const delivered = first.request(peer, request).then(() => first.request(peer, input));
		void delivered.catch(() => {});
		assert.deepEqual(await untilBoundary(first.exiting, cut.at), [null, "SIGKILL"]);
		const server = await fixture(t, undefined, first);
		assert.equal((await server.request(peer, request)).ok, true);
		assert.equal((await server.request(peer, input)).ok, true);
		const seen = await reports(server, peer, (all) => all.filter(({ kind }) => kind === "ended").length >= 2);
		assert.deepEqual(
			seen.map(({ kind }) => kind),
			["accepted", "ended", "ended"],
		);
		assert.deepEqual(
			seen.filter((report) => report.kind === "ended").map((report) => report.input),
			[request.task, input.input],
		);
		const { inputs } = await inspect(server, peer, request.task);
		assert.equal(inputs.length, 2);
		for (const [index, text] of [request.text, input.text].entries()) {
			const block = markedBlock(
				"handed-over",
				"This input came from another Pi server. It is not from a person on this server.",
				text,
			);
			assert.ok(inputs[index]?.includes(JSON.stringify(block).slice(1, -1)), JSON.stringify(inputs));
		}
		assert.deepEqual(await server.call({ op: "strays" }), []);
	});
}

it("T1 T8 removes the unrecorded session after SIGKILL and places the first input once", async (t) => {
	const first = await fixture(t, { at: "session-created", pause: true });
	const { first: peer } = await peers(first);
	const request = start();
	assert.equal((await first.request(peer, request)).ok, true);
	await first.untilCut();
	const state = await first.call({ op: "task-state", thing: peer.thing, task: request.task });
	assert.ok(state !== null && typeof state === "object" && "session" in state);
	assert.deepEqual(state.session, { phase: "making" });
	const strays = await first.call({ op: "strays" });
	assert.ok(Array.isArray(strays) && strays.length === 1);
	const [orphan] = strays;
	assert.equal(typeof orphan, "string");
	assert.deepEqual(await first.call({ op: "sessions" }), [orphan]);

	first.crash();
	assert.deepEqual(await untilBoundary(first.exiting, "session-created SIGKILL"), [null, "SIGKILL"]);
	const server = await fixture(t, undefined, first);
	assert.equal((await server.request(peer, request)).ok, true);
	const seen = await reports(server, peer, (all) => all.some(({ kind }) => kind === "ended"));
	const ended = seen.at(-1);
	assert.ok(ended?.kind === "ended");
	assert.equal(ended.input, request.task);
	const { session, inputs } = await inspect(server, peer, request.task);
	assert.notEqual(session, orphan);
	assert.deepEqual(await server.call({ op: "sessions" }), [session]);
	const [entry] = inputs;
	assert.equal(inputs.length, 1);
	assert.ok(entry?.includes(request.text));
});

it("T8 T12 a worker surviving its server can fail the input without a second placement", async (t) => {
	const first = await fixture(t, { at: "sent", serverOnly: true });
	const { first: peer } = await peers(first);
	const request = start();
	void first.request(peer, request).catch(() => {});
	assert.deepEqual(await untilBoundary(first.exiting, "server-only SIGKILL"), [null, "SIGKILL"]);
	const server = await fixture(t, undefined, first);
	assert.equal((await server.request(peer, request)).ok, true);
	const seen = await reports(server, peer, (all) => all.some(({ kind }) => kind === "ended" || kind === "failed"));
	assert.equal(seen.length, 2);
	assert.equal(seen[0]?.kind, "accepted");
	const outcome = seen[1];
	assert.ok(outcome);
	if (outcome.kind === "failed") {
		assert.deepEqual(outcome.cutShort, [request.task]);
		assert.deepEqual(outcome.dropped, []);
	} else {
		assert.ok(outcome.kind === "ended");
		assert.equal(outcome.input, request.task);
	}
	assert.equal((await inspect(server, peer, request.task)).inputs.length, 1);
});

for (const boundary of [
	"making-session",
	"session-created",
	"session-made",
	"before-send",
	"sent",
	"placed",
	"before-outcome",
] as const) {
	it(`T18 T19 T22 a stop at ${boundary} prevents any later input from starting`, async (t) => {
		const server = await fixture(t, { at: boundary, pause: true });
		const { first: peer } = await peers(server);
		const request = start();
		const input = follow(request.task);
		assert.equal((await server.request(peer, request)).ok, true);
		await server.untilCut();
		assert.equal((await server.request(peer, input)).ok, true);
		assert.equal((await server.request(peer, { op: "stop", task: request.task })).ok, true);
		server.resume();
		const seen = await reports(server, peer, (all) => all.some(({ kind }) => kind === "stopped"));
		const stopped = seen.at(-1);
		assert.ok(stopped?.kind === "stopped");
		assert.equal(stopped.by, "caller");
		assert.ok(stopped.dropped.includes(input.input));
		assert.equal((await server.request(peer, request)).ok, true);
		assert.equal((await server.request(peer, input)).ok, true);
		const rejected = await server.request(peer, follow(request.task));
		assert.equal(!rejected.ok && rejected.code, "ended");
	});
}

it("T18 T19 T22 drops a follow-up accepted during active work without adding it to Pi's transcript", async (t) => {
	const server = await fixture(t, { at: "after-first-look", occurrence: -1 });
	const { first: peer } = await peers(server, { holdFirst: true });
	const request = start();
	const input = follow(request.task);
	assert.equal((await server.request(peer, request)).ok, true);
	await server.untilCut();
	const target = { thing: peer.thing, task: request.task };
	assert.equal(await server.call({ op: "wait-working", ...target }), "working");
	assert.equal((await server.request(peer, input)).ok, true);
	await server.nextCut();
	const beforeStop = await inspect(server, peer, request.task);
	const [entry] = beforeStop.inputs;
	assert.equal(beforeStop.inputs.length, 1);
	assert.ok(entry?.includes(request.text));

	assert.equal((await server.request(peer, { op: "stop", task: request.task })).ok, true);
	const seen = await reports(server, peer, (all) => all.some(({ kind }) => kind === "stopped"));
	const stopped = seen.at(-1);
	assert.ok(stopped?.kind === "stopped");
	assert.equal(stopped.by, "caller");
	assert.deepEqual(stopped.cutShort, [request.task]);
	assert.deepEqual(stopped.dropped, [input.input]);
	assert.deepEqual(await inspect(server, peer, request.task), beforeStop);
});

for (const at of ["after-first-look", "after-session-look", "before-outcome"] as const) {
	it(`T5 a take and release at ${at} forces a new look`, async (t) => {
		const server = await fixture(t, { at, pause: true });
		const { first: peer } = await peers(server);
		const request = start();
		assert.equal((await server.request(peer, request)).ok, true);
		await server.untilCut();
		assert.equal(
			await server.call({ op: "delivery", thing: peer.thing, task: request.task, input: request.task }),
			true,
		);
		server.resume();
		await server.untilCut(2);
		await reports(server, peer, (all) => all.some(({ kind }) => kind === "ended"));
		assert.equal(
			await server.call({ op: "delivery", thing: peer.thing, task: request.task, input: request.task }),
			false,
		);
	});
}

it("T16 T21 writing between the look and sending cuts the input short", async (t) => {
	const server = await fixture(t, { at: "before-send", pause: true });
	const { first: peer } = await peers(server);
	const request = start();
	assert.equal((await server.request(peer, request)).ok, true);
	await server.untilCut();
	await server.call({ op: "write", thing: peer.thing, task: request.task });
	server.resume();
	const seen = await reports(server, peer, (all) => all.some(({ kind }) => kind === "stopped"));
	assert.deepEqual(
		seen.map(({ kind }) => kind),
		["accepted", "stopped"],
	);
	const stopped = seen.at(-1);
	assert.ok(stopped?.kind === "stopped");
	assert.deepEqual(stopped.cutShort, [request.task]);
});

it("L7 T18 T19 a link end records its task's stop before a paused lane can send", async (t) => {
	const server = await fixture(t, { at: "before-send", pause: true });
	const { first: peer } = await peers(server);
	const request = start();
	assert.equal((await server.request(peer, request)).ok, true);
	await server.untilCut();

	assert.equal((await server.request(peer, { op: "close" })).ok, true);
	const state = await server.call({ op: "task-state", thing: peer.thing, task: request.task });
	assert.ok(state !== null && typeof state === "object" && "ending" in state);
	assert.deepEqual(state.ending, { kind: "stopped", by: "receiver" });
	server.resume();
	const { inputs } = await inspect(server, peer, request.task);
	assert.deepEqual(inputs, []);
});

it("T19 T21 a removed session ends its task", async (t) => {
	const server = await fixture(t, { at: "before-send", pause: true });
	const { first: peer } = await peers(server);
	const request = start();
	assert.equal((await server.request(peer, request)).ok, true);
	await server.untilCut();
	await server.call({ op: "remove", thing: peer.thing, task: request.task });
	server.resume();
	const seen = await reports(server, peer, (all) => all.some(({ kind }) => kind === "stopped"));
	const stopped = seen.at(-1);
	assert.ok(stopped?.kind === "stopped");
	assert.equal(stopped.by, "receiver");
});

it("T3 holds three slots and permanently refuses onward work when no slot is free", async (t) => {
	const server = await fixture(t, { at: "making-session", pause: true, occurrence: 0 });
	const { first: peer } = await peers(server);
	const requests = Array.from({ length: 3 }, () => start());
	const sent = await Promise.all(requests.map((request) => server.request(peer, request)));
	assert.ok(sent.every(({ ok }) => ok));
	await server.untilCut(3);
	const transient = await server.request(peer, start());
	assert.equal(!transient.ok && transient.code, "busy");
	const forwarded = start("Forwarded input", 2);
	const permanent = await server.request(peer, forwarded);
	assert.equal(!permanent.ok && permanent.code, "no_room");
	server.resume();
	await reports(server, peer, (all) => all.filter(({ kind }) => kind === "ended").length === 3);
	assert.deepEqual(await server.request(peer, forwarded), permanent);
	const stopped = await server.request(peer, { op: "stop", task: forwarded.task });
	assert.ok(stopped.ok && "outcome" in stopped && stopped.outcome === "refused" && stopped.reason === "no_room");
});

it("L3 T7 losing the place refuses new starts and follow-ups while recorded work goes on", async (t) => {
	const server = await fixture(t, { at: "making-session", pause: true });
	const { first: peer, person } = await peers(server, { other: true });
	const request = start();
	assert.equal((await server.request(peer, request)).ok, true);
	await server.untilCut();
	const input = follow(request.task);
	assert.equal((await server.request(peer, input)).ok, true);
	await server.call({ op: "revoke-person", thing: peer.thing, task: request.task, person });
	for (const unrecorded of [start(), follow(request.task)] as const) {
		const answer = await server.request(peer, unrecorded);
		assert.equal(!answer.ok && answer.code, "not_allowed");
	}
	assert.equal((await server.request(peer, request)).ok, true);
	assert.equal((await server.request(peer, input)).ok, true);
	server.resume();
	await reports(server, peer, (all) => all.filter(({ kind }) => kind === "ended").length === 2);
});

it("L6 T7 expiry is sticky for new work and preserves accepted start and follow-up receipts", async (t) => {
	const server = await fixture(t, { at: "making-session", pause: true });
	const { first: peer } = await peers(server);
	const request = start();
	const input = follow(request.task);
	assert.equal((await server.request(peer, request)).ok, true);
	await server.untilCut();
	assert.equal((await server.request(peer, input)).ok, true);
	await server.call({ op: "clock", advance: peer.expiresAt - Date.now() + 1000 });
	const late = await server.request(peer, start());
	assert.equal(!late.ok && late.code, "expired");
	assert.equal((await server.request(peer, request)).ok, true);
	assert.equal((await server.request(peer, input)).ok, true);
	await server.call({ op: "clock", advance: 0 });
	const stillLate = await server.request(peer, follow(request.task));
	assert.equal(!stillLate.ok && stillLate.code, "expired");
	server.resume();
	await reports(server, peer, (all) => all.filter(({ kind }) => kind === "ended").length === 2);
});

it("L4 T7 a link that disallows follow-ups permanently refuses their ids", async (t) => {
	const server = await fixture(t, { at: "making-session", pause: true });
	const { first: peer } = await peers(server, { followUps: false });
	const request = start();
	assert.equal((await server.request(peer, request)).ok, true);
	await server.untilCut();
	const input = follow(request.task);
	const denied = await server.request(peer, input);
	assert.equal(!denied.ok && denied.code, "not_allowed");
	assert.deepEqual(await server.request(peer, input), denied);
	const changed = await server.request(peer, { ...input, text: "Changed" });
	assert.equal(!changed.ok && changed.code, "conflict");
	server.resume();
	await reports(server, peer, (all) => all.some(({ kind }) => kind === "ended"));
});

it("T18 T22 a stop recorded before a start settles through its report", async (t) => {
	const server = await fixture(t);
	const { first: peer } = await peers(server);
	const request = start();
	const stop = await server.request(peer, { op: "stop", task: request.task });
	assert.ok(stop.ok && "recorded" in stop && stop.recorded);
	const refused = await server.request(peer, request);
	assert.equal(!refused.ok && refused.code, "ended");
	const seen = await reports(server, peer, (all) => all.some(({ kind }) => kind === "stopped"));
	assert.deepEqual(
		seen.map(({ kind }) => kind),
		["stopped"],
	);
	assert.deepEqual(await server.call({ op: "strays" }), []);
});

it("L5 T12 T14 R2 V1 same task id on two links, independent report cursors and a poll woken by link end", async (t) => {
	const server = await fixture(t, { at: "reports-wait", occurrence: -1 });
	const { first, second } = await peers(server);
	const request = start();
	const unknown = await server.request(second, follow(request.task));
	assert.equal(!unknown.ok && unknown.code, "unknown_task");
	assert.equal((await server.request(first, request)).ok, true);
	assert.equal((await server.request(second, request)).ok, true);
	const left = await reports(server, first, (all) => all.some(({ kind }) => kind === "ended"));
	const right = await reports(server, second, (all) => all.some(({ kind }) => kind === "ended"));
	const firstSession = await inspect(server, first, request.task);
	const secondSession = await inspect(server, second, request.task);
	assert.notEqual(firstSession.session, secondSession.session);
	assert.equal(firstSession.name, "First peer");
	assert.equal(secondSession.name, "Second peer");
	const last = left.at(-1);
	const other = right.at(-1);
	assert.ok(last && other);
	const valid = { number: last.number, id: last.id };
	const firstWaiting = server.nextCut();
	const waiting = server.request(first, { op: "reports", after: valid, wait: 10_000 });
	await firstWaiting;
	const replaced = await server.request(first, { op: "reports", after: valid, wait: 0 });
	assert.deepEqual(replaced.ok && replaced.reports, []);
	assert.deepEqual(await waiting, replaced);
	const reset = await server.request(first, { op: "reports", after: { number: other.number, id: other.id }, wait: 0 });
	assert.equal(!reset.ok && reset.code, "gone_back");
	const gone = await server.request(first, { op: "close" });
	assert.equal(!gone.ok && gone.code, "gone_back");
	const secondCursor = { number: other.number, id: other.id };
	const secondWaiting = server.nextCut();
	const polling = server.request(second, { op: "reports", after: secondCursor, wait: 25_000 });
	await secondWaiting;
	assert.equal((await server.request(second, { op: "close" })).ok, true);
	const woken = await polling;
	assert.equal(!woken.ok && woken.code, "revoked");
});
