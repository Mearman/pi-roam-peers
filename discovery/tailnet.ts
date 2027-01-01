import { type ExecFileOptionsWithStringEncoding, execFile } from "node:child_process";
import { promisify } from "node:util";
import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { peersPlugin } from "../plugin.ts";
import { type Source, Sources, SourceUnavailable } from "./sources.ts";

const CLI = "tailscale";
const MAC_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const STATUS_MS = 3_000;
const STATUS_BYTES = 4 * 1024 * 1024;
const DNS_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const runFile = promisify(execFile);
type RunFile = (
	file: string,
	args: readonly string[],
	options: ExecFileOptionsWithStringEncoding,
) => Promise<{ stdout: string }>;

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function executableMissing(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function status(run: RunFile, platform: NodeJS.Platform, visit: AbortSignal): Promise<unknown> {
	const deadline = AbortSignal.timeout(STATUS_MS);
	const signal = AbortSignal.any([visit, deadline]);
	const options: ExecFileOptionsWithStringEncoding = {
		encoding: "utf8",
		env: { ...process.env, TAILSCALE_BE_CLI: "1" },
		maxBuffer: STATUS_BYTES,
		killSignal: "SIGKILL",
		shell: false,
		signal,
	};
	const invoke = (file: string) => run(file, ["status", "--json"], options);
	try {
		signal.throwIfAborted();
		const { stdout } = await invoke(CLI).catch((error: unknown) => {
			signal.throwIfAborted();
			if (platform === "darwin" && executableMissing(error)) return invoke(MAC_CLI);
			throw error;
		});
		signal.throwIfAborted();
		const value: unknown = JSON.parse(stdout);
		return value;
	} catch (error) {
		visit.throwIfAborted();
		if (deadline.aborted) throw new SourceUnavailable("timed-out");
		if (executableMissing(error)) throw new SourceUnavailable("not-installed");
		// The CLI has no JSON status when it cannot connect to its local service.
		if (
			error instanceof Error &&
			"stderr" in error &&
			typeof error.stderr === "string" &&
			/(?:failed to connect to local tailscaled; it doesn't appear to be running|systemd tailscaled\.service not running)/i.test(
				error.stderr,
			)
		) {
			throw new SourceUnavailable("not-running");
		}
		throw new SourceUnavailable("failed");
	}
}

/** Adds the local Tailscale source to server-side discovery. */
export function serveTailnet(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, peersPlugin.id("tailnet-discovery"), (self) => {
		self.contribute(Sources, [tailnetSource()]);
	});
}

/** Lists online peers from one local status read per search. Closing the search cancels the read. */
export function tailnetSource(run: RunFile = runFile, platform: NodeJS.Platform = process.platform): Source {
	const source = "tailnet";
	return {
		name: source,
		title: "Tailscale",
		async *search({ signal }) {
			const value = await status(run, platform, signal);
			if (!record(value)) throw new SourceUnavailable("failed");
			switch (value.BackendState) {
				case "NeedsLogin":
					throw new SourceUnavailable("signed-out");
				case "NoState":
				case "Starting":
				case "Stopped":
					throw new SourceUnavailable("not-running");
				case "Running":
					break;
				default:
					throw new SourceUnavailable("failed");
			}
			if (value.Peer === null) return;
			if (!record(value.Peer)) throw new SourceUnavailable("failed");
			for (const peer of Object.values(value.Peer)) {
				signal.throwIfAborted();
				if (!record(peer) || peer.Online !== true || typeof peer.DNSName !== "string") continue;
				const name = peer.DNSName.replace(/\.$/, "");
				if (name.length <= 253 && DNS_NAME.test(name)) yield { source, name, address: `https://${name}` };
			}
		},
	};
}
