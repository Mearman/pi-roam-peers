import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { it, type TestContext } from "node:test";
import type { RadiusAccessValue } from "@earendil-works/pi-roam/v1/server/radius";
import { radiusSource } from "../src/discovery/radius.ts";
import { searchPeers } from "../src/discovery/search.ts";
import type { Source } from "../src/discovery/sources.ts";

async function listen(t: TestContext, respond: RequestListener): Promise<string> {
	const server = createServer(respond).listen(0, "127.0.0.1");
	t.after(() => {
		server.closeAllConnections();
		return new Promise<void>((resolve) => server.close(() => resolve()));
	});
	await once(server, "listening");
	const socket = server.address();
	assert.ok(socket && typeof socket === "object");
	return `http://127.0.0.1:${socket.port}`;
}

function access(gateway: string): RadiusAccessValue {
	return {
		gateway,
		principal: "account",
		organization: "mine",
		token: async () => "directory-bearer",
	};
}

it("D2: Radius uses the bearer once at its gateway and only lists unverified Pi names", async (t) => {
	let candidateRequests = 0;
	const candidate = await listen(t, (_req, res) => {
		candidateRequests++;
		res.writeHead(404).end();
	});
	const requests: (string | undefined)[][] = [];
	let tokens = 0;
	const pi = {
		serverId: "11111111-1111-1111-1111-111111111111",
		kind: "pi",
		name: "Workshop Pi",
		organization: { id: "mine", name: "My organisation" },
		address: candidate,
	};
	const gateway = await listen(t, (req, res) => {
		requests.push([
			req.method,
			req.url,
			req.headers.authorization,
			req.headers.cookie,
			req.headers["content-length"],
		]);
		res.end(
			JSON.stringify({
				servers: [
					pi,
					{ ...pi, name: "Duplicate" },
					{
						...pi,
						serverId: "22222222-2222-2222-2222-222222222222",
						name: "Shared Pi",
						shared: true,
						organization: { id: "other" },
					},
					{ ...pi, serverId: "33333333-3333-3333-3333-333333333333", organization: { id: "other" } },
					{ ...pi, serverId: "44444444-4444-4444-4444-444444444444", kind: "env" },
				],
			}),
		);
	});
	const signedIn = {
		value: {
			...access(gateway),
			token: async () => {
				tokens++;
				return "directory-bearer";
			},
		},
	};
	const source = radiusSource(() => signedIn);
	assert.equal(tokens, 0);
	const result = await searchPeers([source]);
	assert.deepEqual(requests, [["GET", "/v1/pi/servers?kind=pi", "Bearer directory-bearer", undefined, undefined]]);
	assert.equal(tokens, 1);
	assert.equal(candidateRequests, 0);
	assert.deepEqual(result.candidates, []);
	assert.deepEqual(result.failures, []);
	assert.deepEqual(
		result.listed.map(({ name, source, title }) => [name, source, title]),
		[
			["Workshop Pi", "radius", "Radius"],
			["Shared Pi", "radius", "Radius"],
		],
	);
	assert.doesNotMatch(JSON.stringify(result), /directory-bearer|My organisation|http:/);
});

it("D2 D5: Radius redirects are refused without contacting their destination", async (t) => {
	let redirected = 0;
	const destination = await listen(t, (_req, res) => {
		redirected++;
		res.end();
	});
	const gateway = await listen(t, (_req, res) => res.writeHead(302, { location: destination }).end());
	const signedIn = { value: access(gateway) };
	const result = await searchPeers([radiusSource(() => signedIn)]);
	assert.equal(redirected, 0);
	assert.deepEqual(result.failures, [{ source: "radius", title: "Radius", reason: "unreachable" }]);
});

it("D5: a missing, signed-out, unavailable or refused Radius directory leaves other sources alone", async (t) => {
	const gateway = await listen(t, (req, res) => {
		if (req.headers.authorization === "Bearer unavailable") {
			res.writeHead(404).end(JSON.stringify({ error: "pi_shell_not_enabled" }));
		} else {
			res.writeHead(401).end("directory-bearer");
		}
	});
	const another: Source = {
		name: "other",
		title: "Other",
		async *search() {
			yield { source: "other", name: "Another Pi", id: "another" };
		},
	};
	const cases = [
		{ entry: undefined, reason: "not-offered" },
		{ entry: { value: undefined }, reason: "signed-out" },
		{ entry: { value: { ...access(gateway), token: async () => "unavailable" } }, reason: "not-offered" },
		{ entry: { value: access(gateway) }, reason: "unreachable" },
	];
	for (const { entry, reason } of cases) {
		const result = await searchPeers([radiusSource(() => entry), another]);
		assert.deepEqual(result.failures, [{ source: "radius", title: "Radius", reason }]);
		assert.deepEqual(result.listed, [{ source: "other", title: "Other", name: "Another Pi", id: "another" }]);
	}
});
