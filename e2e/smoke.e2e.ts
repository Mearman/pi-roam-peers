// Two real servers with the plugin installed, and the tools the other end to end tests are built from: the scripted model, the proxy and `kill -9`.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type Ctx,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	uuidv7,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ScriptedModel, scriptedModel } from "./model.ts";
import { asOwner } from "./owner.ts";
import { proxy } from "./proxy.ts";
import { type PiServer, startServer } from "./server.ts";

/** How long an answer may take to show, a session's first worker included. */
const ANSWER_MS = 90_000;
const POLL_MS = 100;

/** A project of its own with one new session in it, made by the owner; the session's id. */
function makeSession(server: PiServer): Promise<SessionId> {
	return asOwner(server, async (ctx) => {
		const top = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		assert.ok(top.makeWorkspace, "the owner may make workspaces");
		const { workspace } = await top.makeWorkspace(
			{ kind: Project.name, name: "Smoke", input: { folder: server.workFolder } },
			ctx,
		);
		const project = await ctx.get(Workspace, { workspace });
		assert.ok(project.makeWorkspace, "the owner may make sessions");
		const session = await project.makeWorkspace({ kind: SessionWorkspace.name, name: "Smoke", input: {} }, ctx);
		return sessionOf(session.workspace);
	});
}

async function conversation(ctx: Ctx<PiRoamPrincipal>, session: SessionId) {
	const feed = await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
	const { submit, entries } = feed;
	assert.ok(submit && entries, "the owner may send to and read their session");
	return { submit, entries };
}

function say(server: PiServer, session: SessionId, text: string): Promise<void> {
	return asOwner(server, async (ctx) => {
		const { submit } = await conversation(ctx, session);
		await submit({ parts: [text], whenBusy: "followUp", requestId: uuidv7() }, ctx);
	});
}

/** The words of the session's final answers, oldest first. */
function answers(server: PiServer, session: SessionId): Promise<readonly string[]> {
	return asOwner(server, async (ctx) => {
		const { entries } = await conversation(ctx, session);
		const { items } = await entries({ limit: 100, order: "ascending" }, ctx);
		return items.flatMap(finalAnswer);
	});
}

/** The words of an entry that is an assistant message with no tool call. */
function finalAnswer(entry: unknown): readonly string[] {
	if (typeof entry !== "object" || entry === null || !("kind" in entry) || entry.kind !== "pi.assistant") return [];
	assert.ok("model" in entry && Array.isArray(entry.model), "an assistant entry has model messages");
	const parts = entry.model.flatMap((message: unknown): unknown[] => {
		if (typeof message !== "object" || message === null || !("content" in message)) return [];
		const { content } = message;
		return Array.isArray(content) ? content : [];
	});
	const typed = parts.filter((part) => typeof part === "object" && part !== null && "type" in part);
	if (typed.some((part) => part.type === "toolCall")) return [];
	const words = typed.flatMap((part) => (part.type === "text" && "text" in part ? [String(part.text)] : []));
	return words.length === 0 ? [] : [words.join("")];
}

async function until<T>(what: string, read: () => T | Promise<T>, done: (value: T) => boolean): Promise<T> {
	const deadline = Date.now() + ANSWER_MS;
	while (Date.now() < deadline) {
		const value = await read();
		if (done(value)) return value;
		await sleep(POLL_MS);
	}
	throw new Error(`no ${what} after ${ANSWER_MS} ms`);
}

describe("two servers with the plugin installed", () => {
	let model: ScriptedModel;
	let first: PiServer;
	let second: PiServer;
	const servers: PiServer[] = [];

	before(async () => {
		model = await scriptedModel();
		const start = async (name: string): Promise<PiServer> => {
			const server = await startServer({ name, model });
			servers.push(server);
			return server;
		};
		// Both settle before a failure is reported, so the one that did start is there to be stopped.
		const [a, b] = await Promise.allSettled([start("a"), start("b")]);
		if (a.status === "rejected") throw a.reason;
		if (b.status === "rejected") throw b.reason;
		[first, second] = [a.value, b.value];
	});

	after(async () => {
		const stopped = await Promise.allSettled(servers.map((server) => server.stop()));
		await model.close();
		const failed = stopped.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
		if (failed.length > 0) throw new AggregateError(failed, "a server did not stop");
	});

	it("each answers on its port and lists the plugin as on", async () => {
		assert.notEqual(first.port, second.port);
		for (const server of [first, second]) {
			assert.equal((await fetch(server.origin)).status, 200);
			const peers = (await server.plugins()).find((plugin) => plugin.name === "mearman.peers");
			assert.deepEqual(peers, { name: "mearman.peers", state: "loaded", on: true });
		}
	});

	// Before anything else signs in to the second server, so this sign-in is the first and comes after the restart.
	it("lets the owner sign in after a restart", async () => {
		const before = await second.pid();

		await second.restart();

		assert.notEqual(await second.pid(), before);
		assert.ok(await makeSession(second));
	});

	it("has the scripted model answer in a session, and keeps that one answer through kill -9", async () => {
		const session = await makeSession(first);
		await say(first, session, "hello from the owner");
		const answered = await until(
			"answer",
			() => answers(first, session),
			(found) => found.length > 0,
		);
		assert.deepEqual(answered, ["DONE hello from the owner"]);
		const before = await first.pid();

		await first.kill9();

		assert.notEqual(await first.pid(), before);
		// A second exchange, so an answer the restart repeated would have had the time to show.
		await say(first, session, "and again");
		const after = await until(
			"second answer",
			() => answers(first, session),
			(found) => found.includes("DONE and again"),
		);
		assert.deepEqual(after, [...answered, "DONE and again"]);
	});

	it("holds an answer until it is released", async () => {
		const session = await makeSession(second);
		await say(second, session, "wait HOLD:gate");
		await until(
			"request",
			() => model.requests(),
			(requests) => requests.some((request) => request.text.includes("HOLD:gate")),
		);
		assert.deepEqual(await answers(second, session), []);

		model.release("gate");

		await until(
			"answer",
			() => answers(second, session),
			(found) => found.length === 1,
		);
	});

	it("runs the code a CALL names, a command on the server's machine, and answers once its result is there", async () => {
		const session = await makeSession(second);
		await say(second, session, `run CALL:${JSON.stringify('return (await tools.bash({ command: "pwd" })).output')}`);
		const found = await until(
			"answer",
			() => answers(second, session),
			(texts) => texts.length > 0,
		);
		assert.equal(found.length, 1);
		const result = model.requests().find((request) => request.text.includes("CALL:") && request.results.length > 0);
		assert.ok(
			result?.results.join().includes(second.workFolder),
			`not the project's folder: ${result?.results.join()}`,
		);
	});

	it("passes, loses, refuses and delays requests through the proxy", async () => {
		const between = await proxy(first.origin);
		try {
			const ask = () => fetch(`${between.origin}/`, { headers: { connection: "close" } });
			assert.equal((await ask()).status, 200);
			assert.equal(between.seen().length, 1);

			between.dropAnswers(1);
			await assert.rejects(ask());
			assert.equal(between.seen().length, 2, "a request whose answer is lost still reaches the target");
			assert.equal((await ask()).status, 200);

			between.cut();
			await assert.rejects(ask());
			assert.equal(between.seen().length, 3, "a cut proxy passes nothing on");
			between.mend();
			assert.equal((await ask()).status, 200);

			between.delay(300);
			const asked = performance.now();
			await ask();
			assert.ok(performance.now() - asked >= 290, "a delayed request waits");
		} finally {
			await between.close();
		}
	});
});
