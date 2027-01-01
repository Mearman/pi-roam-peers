// Pi's files stay outside the plugin for its component harness; the plugin's production dependencies stay inside for its build.
import { spawn } from "node:child_process";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
	for (const dependency of await dependencies(root)) {
		await cp(join(root, dependency), join(plugin, dependency), { recursive: true });
	}
	await symlink(join(root, "node_modules"), join(temporary, "node_modules"), "dir");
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
		{ cwd: plugin, stdio: "inherit" },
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
