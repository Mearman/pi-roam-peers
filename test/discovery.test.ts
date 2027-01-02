import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, PI_WORKSPACE, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AnnouncingKind } from "../src/discovery/announcing-kind.ts";
import { HELLO_PATH } from "../src/discovery/contract.ts";
import { searchPeers } from "../src/discovery/search.ts";
import type { Source } from "../src/discovery/sources.ts";
import { pluginCopy } from "./plugin-copy.ts";

it("D2 D4 D5: only anonymous greetings are tried, unverified replies sort first, and sources fail independently", async (t) => {
	const paths: string[] = [];
	const peers = ["silent", "hello", "redirect", "large", "wrong"].map((kind) =>
		createServer((req, res) => {
			paths.push(`${kind} ${req.method} ${req.url}`);
			assert.equal(req.headers.cookie, undefined);
			assert.equal(req.headers.authorization, undefined);
			assert.equal(req.headers.referer, undefined);
			assert.equal(req.headers["content-length"], undefined);
			req.on("data", () => assert.fail("The greeting has no request body"));
			if (kind === "silent") res.writeHead(404).end();
			else if (kind === "redirect") res.writeHead(302, { location: "/other" }).end();
			else if (kind === "large") res.end(JSON.stringify({ versions: [1], name: "X".repeat(2048) }));
			else if (kind === "wrong") res.end(JSON.stringify({ versions: [], name: "Wrong" }));
			else res.end(JSON.stringify({ versions: [1], name: `\u0000${"A".repeat(81)}` }));
		}),
	);
	const origins = await Promise.all(
		peers.map(async (peer) => {
			peer.listen(0, "127.0.0.1");
			t.after(() => {
				peer.closeAllConnections();
				return new Promise<void>((resolve) => peer.close(() => resolve()));
			});
			await once(peer, "listening");
			const socket = peer.address();
			assert.ok(socket && typeof socket === "object");
			return `http://127.0.0.1:${socket.port}`;
		}),
	);
	const sources: Source[] = [
		{
			name: "broken",
			title: "Broken source",
			search() {
				throw new Error("Source offline");
			},
		},
		{
			name: "scripted",
			title: "Scripted source",
			async *search() {
				for (const address of origins) yield { source: "scripted", name: "C\u0007andidate", address };
				yield { source: "scripted", name: "Invalid", address: `${origins[0]}?code=private` };
			},
		},
	];
	const result = await searchPeers(sources);
	assert.deepEqual(
		paths.sort(),
		["hello", "large", "redirect", "silent", "wrong"].map((kind) => `${kind} GET ${HELLO_PATH}`),
	);
	assert.deepEqual(result.failures, [{ source: "broken", title: "Broken source", reason: "failed" }]);
	assert.deepEqual(
		result.candidates.map(({ address, name, greeted }) => [address, name, greeted]),
		[
			[origins[1], "A".repeat(80), true],
			...[origins[0], ...origins.slice(2)].map((address) => [address, "Candidate", false]),
		],
	);
});

it("D3: aborting a search stops its sources", async () => {
	const controller = new AbortController();
	const started = Promise.withResolvers<AbortSignal>();
	const ended = Promise.withResolvers<void>();
	const source: Source = {
		name: "waiting",
		title: "Waiting",
		async *search({ signal }) {
			const waiting = once(signal, "abort");
			started.resolve(signal);
			try {
				await waiting;
				yield { source: "waiting", name: "Too late", address: "http://127.0.0.1:1" };
			} finally {
				ended.resolve();
			}
		},
	};
	const search = searchPeers([source], controller.signal);
	const signal = await started.promise;
	controller.abort();
	await ended.promise;
	assert.equal(signal.aborted, true);
	await assert.rejects(search, { name: "AbortError" });
});

it("D3: the Pi-wide setting controls the same greeting for anonymous requests before and after restart", async (t) => {
	const copy = await pluginCopy();
	let server = await testServer({ plugins: [copy.path] }, context);
	t.after(async () => {
		await server.close(context);
		await copy.remove();
	});
	const person = await owner(server, context);
	const seed = await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: AnnouncingKind.name });
		return until(thing, (id) => id !== "", within("the discovery setting", ctx));
	}, context);
	assert.ok(seed);
	const update = (enabled: boolean, name?: string) =>
		server.host.root(
			async (ctx) => {
				const setting = await ctx.get(AnnouncingKind.contract, { thing: seed, workspace: PI_WORKSPACE });
				assert.ok(setting.setAnnouncement);
				await setting.setAnnouncement({ enabled, name }, ctx);
			},
			context,
			{ principal: person },
		);
	const missing = async () => {
		const root = `http://127.0.0.1:${server.port}`;
		// Pi's catch-all page serves HTML for an unmatched GET. A missing web asset uses its ordinary HTTP 404.
		const absentAsset = `${root}/_chord/web/assets/peers-greeting-test-missing.js`;
		const requests: { headers: HeadersInit; status: number }[] = [
			{ headers: {}, status: 404 },
			{ headers: { "sec-fetch-site": "cross-site", origin: "https://elsewhere.example" }, status: 403 },
		];
		for (const { headers, status } of requests) {
			const [greeting, absent] = await Promise.all([
				fetch(root + HELLO_PATH, { headers }),
				fetch(absentAsset, { headers }),
			]);
			assert.equal(greeting.status, status);
			assert.equal(greeting.status, absent.status);
			for (const header of ["content-type", "content-length", "cache-control"]) {
				assert.equal(greeting.headers.get(header), absent.headers.get(header));
			}
			assert.equal(await greeting.text(), await absent.text());
		}
	};
	await missing();
	await assert.rejects(update(true), { code: "invalid" });
	await update(true, "A chosen name");
	server = await server.restart(context);
	const response = await fetch(`http://127.0.0.1:${server.port}${HELLO_PATH}`);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { name: "A chosen name", versions: [1] });
	await update(false);
	await missing();
});
