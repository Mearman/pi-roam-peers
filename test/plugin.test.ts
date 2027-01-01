// The plugin on Pi Roam's hosts, and its texts.

import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, PluginInfo, until } from "@earendil-works/pi-roam/v1";
import { ids, owner, testPlugin, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { INCOMING_END_KEYS, messages } from "../messages.ts";
import { peersPlugin } from "../plugin.ts";
import { pluginCopy } from "./plugin-copy.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

it("loads on a server with no reported error", async () => {
	const copy = await pluginCopy();
	const server = await testServer({ plugins: [copy.path] }, context);
	try {
		// A plugin's row is for signed-in people to read.
		const principal = await owner(server, context);
		await server.host.root(
			async (ctx) => {
				const { info } = await ctx.get(PluginInfo, { name: peersPlugin.name });
				// A plugin the server left out would report no error either.
				await until(info, (row) => row?.title === "Linked Pis", within("the plugin's row", ctx));
			},
			context,
			{ principal },
		);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
		await copy.remove();
	}
});

it("loads its worker facet", async () => {
	const worker = await testPlugin(ROOT, { kind: "worker", session: ids.session("session") }, context);
	await worker.close(context);
});

it("has a text for every key, in every catalogue", () => {
	const [first] = messages.translations;
	assert.ok(first !== undefined, "an English catalogue");
	const keys = Object.keys(first.messages);
	assert.ok(keys.length > 0, "a catalogue with texts");
	for (const { locale, messages: catalogue } of messages.translations) {
		assert.deepEqual(Object.keys(catalogue), keys, `${locale} has the first catalogue's keys`);
		for (const [key, text] of Object.entries(catalogue)) {
			// A text that takes arguments is rendered with one per parameter.
			const rendered: unknown =
				typeof text === "function" ? Reflect.apply(text, undefined, Array(text.length).fill("x")) : text;
			assert.ok(typeof rendered === "string" && rendered !== "", `${locale}: ${key} has a text`);
		}
	}
});

it("V2: words a name another server gives as its claim", () => {
	const english = messages.in(undefined);
	assert.equal(english("claimedName", "Anna's laptop"), "Calls itself “Anna's laptop”");
	assert.equal(english("claimedAsker", "Anna"), "Asked by “Anna”, as the other server states it");
});

it("L3: ends a link into this server only as L7, L8, F6, R1 and R2 do, never because its person lost the place", () => {
	assert.deepEqual(Object.keys(INCOMING_END_KEYS), ["revoked", "closed", "unconfirmed", "restored", "gone-back"]);
});
