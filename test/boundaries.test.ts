// What `core/` may import, as Biome enforces it with this repository's `biome.json`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BIOME = join(ROOT, "node_modules", ".bin", "biome");
const RULE = "lint/style/noRestrictedImports";

const REFUSED = [
	"@earendil-works/pi-roam",
	"@earendil-works/pi-roam/v1",
	"@earendil-works/pi-roam/v1/server",
	"node:http",
	"http",
	"node:https",
	"https",
	"node:net",
	"net",
	"node:fs",
	"node:fs/promises",
	"fs",
	"fs/promises",
	"node:child_process",
	"child_process",
	"..",
	"../plugin.ts",
	"./../plugin.ts",
	"./nested/../../plugin.ts",
];

const ALLOWED = ["node:crypto", "@earendil-works/pi-schema", "./sibling.ts", "./nested/sibling.ts"];

/** A folder laid out as the repository is, for Biome alone: its configuration, and its modules for `extends`. */
let folder: string;
before(async () => {
	folder = await realpath(await mkdtemp(join(tmpdir(), "pi-roam-peers-boundaries-")));
	await copyFile(join(ROOT, "biome.json"), join(folder, "biome.json"));
	await symlink(join(ROOT, "node_modules"), join(folder, "node_modules"), "dir");
	await mkdir(join(folder, "core"));
});
after(() => rm(folder, { recursive: true, force: true }));

/** Whether Biome refuses the import of `specifier` in the file at `path`. */
async function refused(path: string, specifier: string): Promise<boolean> {
	await writeFile(
		join(folder, path),
		`import * as imported from ${JSON.stringify(specifier)};\n\nexport { imported };\n`,
	);
	const run = spawnSync(BIOME, ["lint", "--reporter=json", path], { cwd: folder, encoding: "utf8" });
	const report: unknown = JSON.parse(run.stdout);
	assert.ok(typeof report === "object" && report !== null && "diagnostics" in report, run.stderr);
	assert.ok(Array.isArray(report.diagnostics), run.stderr);
	assert.ok("summary" in report && typeof report.summary === "object" && report.summary !== null, run.stderr);
	// A fixture Biome left unread would look allowed.
	assert.ok("unchanged" in report.summary && report.summary.unchanged === 1, `Biome read ${path}: ${run.stderr}`);
	return report.diagnostics.some(
		(diagnostic: unknown) =>
			typeof diagnostic === "object" &&
			diagnostic !== null &&
			"category" in diagnostic &&
			diagnostic.category === RULE,
	);
}

describe("the lint rule for core/", () => {
	for (const specifier of REFUSED) {
		it(`refuses ${specifier}`, async () => {
			assert.equal(await refused("core/fixture.ts", specifier), true);
		});
	}
	for (const specifier of ALLOWED) {
		it(`allows ${specifier}`, async () => {
			assert.equal(await refused("core/fixture.ts", specifier), false);
		});
	}
	it("applies to core/ alone", async () => {
		assert.equal(await refused("outside.ts", "node:fs"), false);
	});
});
