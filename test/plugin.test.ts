// The plugin on Pi Roam's hosts, and its texts.

import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, PluginInfo, until } from "@earendil-works/pi-roam/v1";
import { ids, owner, testPlugin, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { messages } from "../messages.ts";
import { peersPlugin } from "../plugin.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** What of the repository is no part of the plugin as a server loads it. */
const LEFT_OUT: ReadonlySet<string> = new Set(["node_modules", ".git", ".e2e"]);

it("loads on a server with no reported error", async () => {
	// The repository without its modules: they hold Pi Roam's own plugins, and `testServer` refuses a plugin folder that has another plugin inside it.
	const own = await mkdtemp(join(tmpdir(), "pi-roam-peers-plugin-"));
	const copy = join(own, "pi-roam-peers");
	await cp(ROOT, copy, { recursive: true, filter: (path) => !LEFT_OUT.has(basename(path)) });
	const server = await testServer({ plugins: [copy] }, context);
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
		await rm(own, { recursive: true, force: true });
	}
});

it("loads its worker facet", async () => {
	const worker = await testPlugin(ROOT, { kind: "worker", session: ids.session("session") }, context);
	await worker.close(context);
});

it("has a text for every key", () => {
	const [english] = messages.translations;
	assert.ok(english !== undefined, "an English catalogue");
	const texts = Object.entries(english.messages);
	assert.ok(texts.length > 0, "a catalogue with texts");
	for (const [key, text] of texts) assert.ok(typeof text === "string" && text !== "", `${key} has a text`);
});
