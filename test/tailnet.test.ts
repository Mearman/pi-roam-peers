import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { it } from "node:test";
import { promisify } from "node:util";
import { HELLO_PATH } from "../src/discovery/contract.ts";
import { searchPeers } from "../src/discovery/search.ts";
import type { Candidate, Source } from "../src/discovery/sources.ts";
import { tailnetSource } from "../src/discovery/tailnet.ts";

const emptyStatus = JSON.stringify({ BackendState: "Running", Peer: null });
const missing = Object.assign(new Error("Executable missing"), { code: "ENOENT" });
const run = promisify(execFile);

async function collect(source: Source): Promise<Candidate[]> {
	const candidates: Candidate[] = [];
	for await (const candidate of source.search({ signal: new AbortController().signal })) candidates.push(candidate);
	return candidates;
}

it("D2: a tailnet search lists only online DNS names and passes only the status arguments to Tailscale", async () => {
	const status = JSON.stringify({
		BackendState: "Running",
		AuthURL: "https://auth.example/secret",
		Self: { DNSName: "self.tail.example.", Online: true },
		Peer: {
			"nodekey:synthetic-online": { DNSName: "online.tail.example.", Online: true, UserID: 1 },
			"nodekey:synthetic-offline": { DNSName: "offline.tail.example.", Online: false },
			"nodekey:synthetic-empty": { DNSName: "", Online: true },
			"nodekey:synthetic-malformed": { DNSName: "first.tail.example@other.example.", Online: true },
		},
		User: { "1": { LoginName: "account@example.invalid", DisplayName: "Example person" } },
	});
	let calls = 0;
	const source = tailnetSource(async (file, args, options) => {
		calls++;
		assert.equal(file, "tailscale");
		assert.deepEqual(args, ["status", "--json"]);
		assert.equal(options.shell, false);
		assert.equal(options.env?.TAILSCALE_BE_CLI, "1");
		assert.equal(options.maxBuffer, 4 * 1024 * 1024);
		assert.equal(options.timeout, 3_000);
		return { stdout: status };
	});
	assert.equal(calls, 0);
	for (let search = 1; search <= 2; search++) {
		assert.deepEqual(await collect(source), [
			{ source: "tailnet", name: "online.tail.example", address: "https://online.tail.example" },
		]);
		assert.equal(calls, search);
	}
});

it("D5: the macOS app is tried only when the executable on PATH is missing", async () => {
	const files: string[] = [];
	const source = tailnetSource(async (file) => {
		files.push(file);
		if (file === "tailscale") throw missing;
		return { stdout: emptyStatus };
	}, "darwin");
	assert.deepEqual(await collect(source), []);
	assert.deepEqual(files, ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]);

	const inaccessible = tailnetSource(async (file) => {
		assert.equal(file, "tailscale");
		throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
	}, "darwin");
	assert.deepEqual((await searchPeers([inaccessible])).failures, [
		{ source: "tailnet", title: "Tailscale", reason: "failed" },
	]);
});

it("D2 D5: tailnet failures report fixed reasons and a separate source still finds a peer", async (t) => {
	const server = createServer((req, res) => {
		assert.equal(req.url, HELLO_PATH);
		assert.equal(req.headers.authorization, undefined);
		assert.equal(req.headers.cookie, undefined);
		res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
	const bound = server.address();
	assert.ok(bound && typeof bound !== "string");
	const address = `http://127.0.0.1:${bound.port}`;
	const other: Source = {
		name: "other",
		title: "Other",
		async *search() {
			yield { source: "other", name: "Loopback Pi", address };
		},
	};
	const daemon = Object.assign(new Error("Command failed"), {
		code: 1,
		stderr: "failed to connect to local tailscaled; it doesn't appear to be running",
	});
	const cases: readonly [string, () => Promise<{ stdout: string }>][] = [
		[
			"not-installed",
			async () => {
				throw missing;
			},
		],
		[
			"not-running",
			async () => {
				throw daemon;
			},
		],
		["not-running", async () => ({ stdout: '{"BackendState":"Stopped","Peer":null}' })],
		["signed-out", async () => ({ stdout: '{"BackendState":"NeedsLogin","AuthURL":"https://auth.example/secret"}' })],
		[
			"failed",
			async () => {
				throw new Error("Command failed with account@example.invalid");
			},
		],
		["failed", async () => ({ stdout: '{"BackendState":"Running","Peer":[]}' })],
		["failed", async () => ({ stdout: "{malformed account@example.invalid" })],
	];
	for (const [reason, read] of cases) {
		assert.deepEqual(await searchPeers([tailnetSource(read, "linux"), other]), {
			candidates: [{ source: "other", title: "Other", name: "Loopback Pi", address, greeted: false }],
			listed: [],
			failures: [{ source: "tailnet", title: "Tailscale", reason }],
		});
	}
});

it("D5: a child producing more than 4 MiB of status fails without returning partial output", async () => {
	const source = tailnetSource((_file, _args, options) =>
		run(
			process.execPath,
			["-e", "process.stdout.write(process.argv[1] + ' '.repeat(4 * 1024 * 1024))", emptyStatus],
			options,
		),
	);
	await assert.rejects(collect(source), {
		message: "failed",
	});
});

it("D3 D5: ending a visit aborts the status command", async () => {
	const controller = new AbortController();
	const started = Promise.withResolvers<void>();
	const stopped = Promise.withResolvers<NodeJS.Signals | null>();
	const source = tailnetSource((_file, _args, options) => {
		const status = run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options);
		status.child.once("close", (_code, signal) => stopped.resolve(signal));
		started.resolve();
		return status;
	});
	const result = searchPeers([source], controller.signal);
	await started.promise;
	controller.abort();
	await assert.rejects(result, { name: "AbortError" });
	assert.ok(await stopped.promise, "Cancelling the search terminates the status process");
});

it("D5: status taking over three seconds is reported as a source timeout", async () => {
	const source = tailnetSource((_file, _args, options) =>
		run(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 4000)"], options),
	);
	assert.deepEqual((await searchPeers([source])).failures, [
		{ source: "tailnet", title: "Tailscale", reason: "timed-out" },
	]);
});
