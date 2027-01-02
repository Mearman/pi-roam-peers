import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { UNSUPPORTED_VERSION } from "../src/core/wire.ts";
import { pluginCopy, waitForReceiver } from "./plugin-copy.ts";

const GUIDES = [
	"README.md",
	"docs/using.md",
	"docs/tailnet.md",
	"docs/local-network.md",
	"docs/radius.md",
	"docs/limits.md",
];
const run = promisify(execFile);

it("C4: the offer guide explains how to isolate the receiver's place", async () => {
	const using = await readFile(new URL("../docs/using.md", import.meta.url), "utf8");
	assert.match(using, /shares nothing with other places/);
	assert.match(using, /files or documents both can open/);
});

it("guide commands run against a real Pi or name the account or machine they need", async () => {
	const scripts: { path: string; command: string }[] = [];
	for (const path of GUIDES) {
		const markdown = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
		assert.match(markdown, /^# [^\n]+\n\n[^#\n][^\n]+\n\n/, path);
		for (const block of markdown.matchAll(
			/^(?<opening>`{3,}|~{3,})(?<info>[^\n]*)\n(?<command>[\s\S]*?)^\k<opening>[ \t]*$/gm,
		)) {
			const before = markdown.slice(0, block.index).trimEnd();
			const paragraph = before.slice(before.lastIndexOf("\n\n") + 2);
			const { info, command } = block.groups ?? {};
			assert.ok(command?.trim(), `${path}: empty code block`);
			if (info === "sh test") {
				scripts.push({ path, command });
			} else {
				assert.match(
					paragraph,
					/^Requires .+\b(?:account|machine)\b[^\n]*\.$/,
					`${path}: name the prerequisite before ${command.trim()}`,
				);
			}
		}
	}

	assert.ok(scripts.length > 0, "a command must exercise the real receiver");
	const copy = await pluginCopy();
	try {
		const server = await testServer({ plugins: [copy.path] }, context);
		try {
			await waitForReceiver(server, context);
			for (const { path, command } of scripts) {
				const { stdout } = await run("sh", ["-eu", "-c", command], {
					cwd: server.dataDir,
					env: { PATH: process.env.PATH, PI_URL: `http://127.0.0.1:${server.port}` },
					timeout: 15_000,
				});
				assert.deepEqual(JSON.parse(stdout), UNSUPPORTED_VERSION, path);
			}
		} finally {
			await server.close(context);
		}
	} finally {
		await copy.remove();
	}
});
