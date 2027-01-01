// The repository as `testServer` can load it (Pi gap: a plugin folder with another plugin inside it is refused).

import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** What of the repository is no part of the plugin as a server loads it. Its modules hold Pi Roam's own plugins. */
const LEFT_OUT: ReadonlySet<string> = new Set(["node_modules", ".git", ".e2e"]);

/** A copy of the repository without what a server does not load, at `path` until `remove`. */
export async function pluginCopy(): Promise<{ readonly path: string; remove(): Promise<void> }> {
	const own = await mkdtemp(join(tmpdir(), "pi-roam-peers-plugin-"));
	const path = join(own, "pi-roam-peers");
	await cp(ROOT, path, { recursive: true, filter: (from) => !LEFT_OUT.has(basename(from)) });
	return { path, remove: () => rm(own, { recursive: true, force: true }) };
}
