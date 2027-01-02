import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { it, type TestContext } from "node:test";
import { send } from "../src/caller/client.ts";
import { randomBytes } from "../src/core/bytes.ts";
import { DEFAULT_LIMITS, MESSAGE_MAX_BYTES } from "../src/core/limits.ts";
import { openRequest, sealAnswer } from "../src/core/seal.ts";

async function serve(t: TestContext, handle: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
	const server = createServer(handle);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	return `http://127.0.0.1:${address.port}`;
}

const link = randomBytes(16);
const key = randomBytes(32);
const terms = { limits: DEFAULT_LIMITS, expiresAt: 123, revision: 0, versions: [1] };

it("Q1, Q2 and Q6: tries accepted routes and takes only a refusal sealed for this exact request", async (t) => {
	let replay: object | undefined;
	const dead = await serve(t, (_req, res) => res.destroy());
	const wrong = await serve(t, (_req, res) => res.end(JSON.stringify(replay ?? { ok: false, code: "revoked" })));
	const live = await serve(t, async (req, res) => {
		assert.equal(req.headers.cookie, undefined);
		const chunks: Uint8Array[] = [];
		for await (const chunk of req) chunks.push(chunk);
		const envelope: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		const { salt } = openRequest(key, envelope);
		replay = sealAnswer(key, link, salt, { ok: false, code: "revoked", forNow: false, text: "", terms });
		res.end(JSON.stringify(replay));
	});
	const ask = (addresses: string[]) =>
		send({ key, link, addresses }, { op: "close" }, { deadline: Date.now() + 3000 });
	assert.equal((await ask([dead, wrong])).kind, "unreachable");
	const result = await ask([dead, wrong, live]);
	assert.equal(result.kind, "refused");
	assert.equal(result.kind === "refused" && result.address, live);
	assert.equal((await ask([wrong])).kind, "unreachable");
});

it("Q9: refuses a redirect and leaves its destination untouched", async (t) => {
	let reached = false;
	const destination = await serve(t, (_req, res) => {
		reached = true;
		res.end("{}");
	});
	const source = await serve(t, (_req, res) => res.writeHead(307, { location: destination }).end());
	const result = await send({ key, link, addresses: [source] }, { op: "close" }, { deadline: Date.now() + 3000 });
	assert.equal(result.kind, "unreachable");
	assert.equal(reached, false);
});

it("Q7 and Q9: aborts a stalled body at the deadline and cuts off an oversized body without waiting for its end", async (t) => {
	const stalled = await serve(t, (_req, res) => res.write("{"));
	const oversize = await serve(t, (_req, res) => res.write(Buffer.alloc(MESSAGE_MAX_BYTES + 1, 32)));
	for (const [address, ms] of [
		[stalled, 150],
		[oversize, 3000],
	] as const) {
		const result = await send({ key, link, addresses: [address] }, { op: "close" }, { deadline: Date.now() + ms });
		assert.equal(result.kind, "unreachable");
	}
});

it("Q2 and Q8: prefers the last authenticated address and treats an unsealed version list as a hint", async (t) => {
	let visits = 0;
	const hint = await serve(t, (_req, res) => {
		visits++;
		res.end(JSON.stringify({ versions: [9, 2] }));
	});
	const live = await serve(t, async (req, res) => {
		const chunks: Uint8Array[] = [];
		for await (const chunk of req) chunks.push(chunk);
		const envelope: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		const { salt } = openRequest(key, envelope);
		res.end(JSON.stringify(sealAnswer(key, link, salt, { ok: true, closed: true, terms })));
	});
	const deadline = Date.now() + 3000;
	assert.deepEqual(await send({ key, link, addresses: [hint], version: 1 }, { op: "close" }, { deadline }), {
		kind: "unreachable",
		failure: { reason: "other-version", versions: [9, 2] },
	});
	const result = await send(
		{ key, link, addresses: [hint, live], lastAddress: live, version: 1 },
		{ op: "close" },
		{ deadline },
	);
	assert.equal(result.kind, "answer");
	assert.equal(visits, 1);
});
