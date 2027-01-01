// The repository as `testServer` can load it (Pi gap: a plugin folder with another plugin inside it is refused).

import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Context, until } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { RECEIVER_PATH } from "../receiver/route.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** What of the repository is no part of the plugin as a server loads it. Its modules hold Pi Roam's own plugins. */
const LEFT_OUT: ReadonlySet<string> = new Set(["node_modules", ".git", ".e2e"]);

/** The packages `package.json` names as the plugin's own dependencies, which a server needs installed beside it. */
async function dependencies(): Promise<string[]> {
	const manifest: unknown = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
	assert.ok(typeof manifest === "object" && manifest !== null && "dependencies" in manifest);
	assert.ok(typeof manifest.dependencies === "object" && manifest.dependencies !== null);
	return Object.keys(manifest.dependencies);
}

/** A copy of the repository as a server loads it, its own dependencies installed and nothing else, at `path` until `remove`. */
export async function pluginCopy(): Promise<{ readonly path: string; remove(): Promise<void> }> {
	const own = await mkdtemp(join(tmpdir(), "pi-roam-peers-plugin-"));
	const path = join(own, "pi-roam-peers");
	await cp(ROOT, path, { recursive: true, filter: (from) => !LEFT_OUT.has(basename(from)) });
	// None of them has dependencies of its own; one that did would fail the build here.
	for (const name of await dependencies()) {
		await cp(join(ROOT, "node_modules", name), join(path, "node_modules", name), { recursive: true });
	}
	return { path, remove: () => rm(own, { recursive: true, force: true }) };
}

/** Waits until startup recovery has published the receiver's HTTP route. */
export async function waitForReceiver(server: TestServer, context: Context): Promise<void> {
	const router = await server.host.registry(Http, context);
	await until(router, (value) => value.route("POST", RECEIVER_PATH) !== undefined, within("the peer route", context));
}
