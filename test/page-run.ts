// Pi's files stay outside the plugin for its component harness; the plugin's production dependencies stay inside for its build.
import { spawn } from "node:child_process";
import { cp, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dependencies } from "./plugin-dependencies.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), "peers-page-"));
try {
	const plugin = join(temporary, "plugin");
	await cp(root, plugin, {
		recursive: true,
		filter: (path) => !["node_modules", ".git", "e2e"].includes(basename(path)),
	});
	// The component harness searches only loopback and also has scripted suggestions.
	await rename(join(plugin, "src", "server.ts"), join(plugin, "src", "server-under-test.ts"));
	await writeFile(
		join(plugin, "src", "server.ts"),
		`import { defineFacet } from "@earendil-works/pi-roam/v1";
import { servePeers } from "./server-under-test.ts";
import { multicastSocket } from "./discovery/mdns.ts";
import { registerScriptedSources } from "../test/discovery-fixture.ts";
export default defineFacet((host, self) => {
	servePeers(host, self, undefined, multicastSocket({ group: "239.255.39.32", iface: "127.0.0.1" }));
	registerScriptedSources(self);
});
`,
	);
	for (const dependency of await dependencies(root)) {
		await cp(join(root, dependency), join(plugin, dependency), { recursive: true });
	}
	await symlink(join(root, "node_modules"), join(temporary, "node_modules"), "dir");
	// Exercise the registered tailnet source without consulting the machine's Tailscale installation.
	await writeFile(
		join(temporary, "tailscale"),
		`#!/bin/sh
test "$#" -eq 2 && test "$1" = status && test "$2" = --json || exit 2
printf '%s\\n' '{"BackendState":"NeedsLogin","Peer":null}'
`,
		{ mode: 0o700 },
	);
	const child = spawn(
		process.execPath,
		[
			"--disable-warning=ExperimentalWarning",
			"--import",
			"@earendil-works/pi-roam/v1/testing/register",
			"--test",
			"--test-timeout=120000",
			"--test-force-exit",
			"test/*.test.tsx",
		],
		{
			cwd: plugin,
			env: { ...process.env, PATH: [temporary, process.env.PATH].filter(Boolean).join(delimiter) },
			stdio: "inherit",
		},
	);
	const code = await new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (value, signal) => {
			if (value === null) reject(new Error(`Page test terminated by ${signal}`));
			else resolve(value);
		});
	});
	process.exitCode = code;
} finally {
	await rm(temporary, { recursive: true, force: true });
}
