import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PI_WORKSPACE, until, Workspace, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { writeRuntimeShrinkwrap } from "../.github/scripts/runtime-shrinkwrap.ts";
import manifest from "../package.json" with { type: "json" };
import lock from "../package-lock.json" with { type: "json" };
import { DEFAULT_LIMITS, IncomingKind, OutgoingKind } from "../src/contract.ts";
import { scriptedModel } from "./model.ts";
import { asOwner } from "./owner.ts";
import { type PiServer, startServer } from "./server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WAIT_MS = 30_000;
const CODEC = "node_modules/@leichtgewicht/ip-codec";
const READER_FILES = [
	"CHANGELOG.md",
	"LICENSE",
	"README.md",
	"docs/limits.md",
	"docs/local-network.md",
	"docs/radius.md",
	"docs/tailnet.md",
	"docs/using.md",
];
const FACET_SOURCE = /^src\/(?:(?:caller|core|discovery|page|receiver|tools)\/)?[a-z][a-z0-9.-]*\.tsx?$/;
const run = promisify(execFile);

async function pack(t: TestContext) {
	const folder = await mkdtemp(join(tmpdir(), "peers-pack-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const source = join(folder, "source");
	await cp(ROOT, source, {
		recursive: true,
		filter: (path) => ![".git", ".e2e", "node_modules", "npm-shrinkwrap.json"].includes(basename(path)),
	});
	await writeRuntimeShrinkwrap(source);
	const { stdout } = await run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", folder], {
		cwd: source,
	});
	const result: unknown = JSON.parse(stdout);
	assert.ok(Array.isArray(result) && result.length === 1);
	const packed: unknown = result[0];
	assert.ok(typeof packed === "object" && packed !== null && "files" in packed && Array.isArray(packed.files));
	const paths = packed.files.map((file: unknown) => {
		assert.ok(typeof file === "object" && file !== null && "path" in file && typeof file.path === "string");
		assert.doesNotMatch(file.path, /\.(?:test|spec|e2e)\.tsx?$/, `a test was packed: ${file.path}`);
		assert.ok(
			FACET_SOURCE.test(file.path) ||
				["npm-shrinkwrap.json", "package.json", "plugin.json", ...READER_FILES].includes(file.path),
			`unexpected file in the tarball: ${file.path}`,
		);
		return file.path;
	});
	for (const required of [
		"plugin.json",
		"package.json",
		"npm-shrinkwrap.json",
		"src/plugin.ts",
		"src/server.ts",
		"src/web.tsx",
		"src/worker.ts",
		...READER_FILES,
	]) {
		assert.ok(paths.includes(required), `the package includes ${required}`);
	}
	return readFile(join(folder, `${manifest.name}-${manifest.version}.tgz`));
}

async function tarballRegistry(t: TestContext, tarball: Buffer) {
	// Pi accepts an npm name, not a tarball path. Serve the exact archive from npm pack as that name.
	const namePath = `/${manifest.name}`;
	const archivePath = `${namePath}/-/${manifest.name}-${manifest.version}.tgz`;
	let downloads = 0;
	const registry = createServer((request, response) => {
		const path = new URL(request.url ?? "/", origin).pathname;
		if (path === namePath) {
			response.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({
					name: manifest.name,
					"dist-tags": { latest: manifest.version },
					versions: {
						[manifest.version]: { ...manifest, dist: { tarball: origin + archivePath } },
					},
				}),
			);
		} else if (path === archivePath) {
			downloads++;
			response.writeHead(200, { "content-type": "application/octet-stream" }).end(tarball);
		} else {
			response.writeHead(302, { location: `https://registry.npmjs.org${path}` }).end();
		}
	});
	registry.listen(0, "127.0.0.1");
	await once(registry, "listening");
	t.after(
		() => new Promise<void>((resolve, reject) => registry.close((error) => (error ? reject(error) : resolve()))),
	);
	const address = registry.address();
	assert.ok(address !== null && typeof address !== "string");
	const origin = `http://127.0.0.1:${address.port}`;
	return { origin, downloads: () => downloads };
}

function project(server: PiServer, name: string) {
	return asOwner(server, async (ctx) => {
		const { makeWorkspace } = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		assert.ok(makeWorkspace);
		return (await makeWorkspace({ kind: Project.name, name, input: { folder: server.workFolder } }, ctx)).workspace;
	});
}

it("F1, L1, S4: a Git commit install and an npm tarball install can form a link", async (t) => {
	const commit =
		process.env.PEERS_GIT_INSTALL_COMMIT ?? (await run("git", ["rev-parse", "HEAD"], { cwd: ROOT })).stdout.trim();
	const registry = await tarballRegistry(t, await pack(t));
	const model = await scriptedModel();
	t.after(() => model.close());
	const [git, npm] = await Promise.allSettled(
		[
			{ name: "install-git", source: `git:github.com/Mearman/pi-roam-peers@${commit}` },
			{ name: "install-npm", source: `npm:${manifest.name}@${manifest.version}`, registry: registry.origin },
		].map(async ({ name, ...install }) => {
			const server = await startServer({ name, model, install });
			t.after(() => server.stop());
			return server;
		}),
	);
	if (git.status === "rejected" && npm.status === "rejected") {
		throw new AggregateError([git.reason, npm.reason], "both plugin installs failed");
	}
	if (git.status === "rejected") throw git.reason;
	if (npm.status === "rejected") throw npm.reason;
	assert.ok(registry.downloads() > 0, "Pi fetched the freshly packed tarball");
	const [caller, receiver] = [git.value, npm.value];
	const sourceRoot = join(receiver.dir, "plugin-sources");
	const sources = (await readdir(sourceRoot, { withFileTypes: true })).filter(
		(entry) => entry.isSymbolicLink() && !entry.name.startsWith("."),
	);
	const [source] = sources;
	assert.ok(sources.length === 1 && source !== undefined, "Pi activated one managed plugin source");
	const codecPath = join(sourceRoot, source.name, CODEC, "package.json");
	const codec: unknown = JSON.parse(await readFile(codecPath, "utf8"));
	assert.ok(typeof codec === "object" && codec !== null && "version" in codec);
	assert.equal(codec.version, lock.packages[CODEC].version, "Pi installed the locked npm codec version");
	const [calling, receiving] = await Promise.all([project(caller, "Calling"), project(receiver, "Receiving")]);

	const { thing: incoming, code } = await asOwner(receiver, async (ctx) => {
		const { makeThing } = await ctx.get(Workspace, { workspace: receiving });
		assert.ok(makeThing);
		const { thing } = await makeThing(
			{ kind: IncomingKind.name, name: "Installed receiver", input: { limits: DEFAULT_LIMITS, lifeDays: 2 } },
			ctx,
		);
		const { offer } = await ctx.get(IncomingKind.contract, { workspace: receiving, thing });
		assert.ok(offer);
		return { thing, code: (await offer({}, ctx)).code };
	});
	const called = await asOwner(caller, async (ctx) => {
		const { makeThing } = await ctx.get(Workspace, { workspace: calling });
		assert.ok(makeThing);
		const { thing } = await makeThing({ kind: OutgoingKind.name, name: "Installed caller", input: {} }, ctx);
		const { link, redeem } = await ctx.get(OutgoingKind.contract, { workspace: calling, thing });
		assert.ok(link && redeem);
		await redeem({ code }, ctx);
		return until(link, (value) => value.state === "in-use", withAbortSignal(AbortSignal.timeout(WAIT_MS), ctx));
	});
	const received = await asOwner(receiver, async (ctx) => {
		const { link } = await ctx.get(IncomingKind.contract, { workspace: receiving, thing: incoming });
		assert.ok(link);
		return until(link, (value) => value.state === "in-use", withAbortSignal(AbortSignal.timeout(WAIT_MS), ctx));
	});
	assert.ok(called.state === "in-use" && received.state === "in-use");
	assert.equal(called.expiresAt, received.expiresAt);
	assert.deepEqual(called.limits, received.limits);
});
