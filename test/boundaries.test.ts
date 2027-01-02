// What `src/core/` may import, an allow list that Biome enforces with this repository's `biome.json`.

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
	"node:tls",
	"node:dgram",
	"node:dns",
	"node:http2",
	"crypto",
	"typebox",
	"@earendil-works/pi-ai",
	"@earendil-works/pi-schema/formats",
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
	await mkdir(join(folder, "src", "core"), { recursive: true });
});
after(() => rm(folder, { recursive: true, force: true }));

/** The ways a file names another module, each as the text of a file that names `from`. */
const FORMS = {
	import: (from: string) => `import * as imported from ${from};\n\nexport { imported };\n`,
	"type import": (from: string) => `import type * as imported from ${from};\n\nexport type { imported };\n`,
	"re-export": (from: string) => `export * from ${from};\n`,
	"dynamic import": (from: string) => `export const imported = await import(${from});\n`,
};

/** Whether Biome refuses the file at `path` naming `specifier` in the given form. */
async function refused(path: string, specifier: string, form: keyof typeof FORMS = "import"): Promise<boolean> {
	await writeFile(join(folder, path), FORMS[form](JSON.stringify(specifier)));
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

describe("the lint rule for src/core/", () => {
	for (const specifier of REFUSED) {
		it(`refuses ${specifier}`, async () => {
			assert.equal(await refused("src/core/fixture.ts", specifier), true);
		});
	}
	for (const specifier of ALLOWED) {
		it(`allows ${specifier}`, async () => {
			assert.equal(await refused("src/core/fixture.ts", specifier), false);
		});
	}
	for (const form of ["type import", "re-export", "dynamic import"] as const) {
		it(`refuses a ${form} of another module`, async () => {
			assert.equal(await refused("src/core/fixture.ts", "node:tls", form), true);
		});
		it(`allows a ${form} of a file in src/core/`, async () => {
			assert.equal(await refused("src/core/fixture.ts", "./sibling.ts", form), false);
		});
	}
	it("applies to src/core/ alone", async () => {
		assert.equal(await refused("outside.ts", "node:fs"), false);
	});
});
