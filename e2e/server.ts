import { dependencies } from "../test/plugin-dependencies.ts";
// Real Pi Roam servers for the end to end tests: each is the installed `pi-roam` command on a folder and a port of its own, with this plugin installed, and an environment that holds nothing of the person's.

import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const REPOSITORY = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(REPOSITORY, "node_modules", ".bin", "pi-roam");

/** How long one `pi-roam` command may take: a first start or install builds every plugin, on a slow machine too. */
const COMMAND_MS = 180_000;
/** How long the supervisor may take to have a killed server answer again. */
const RECOVERY_MS = 60_000;
const POLL_MS = 100;
/** The lines of the server's log an error carries, since the folder that holds the log is removed with the server. */
const LOG_LINES = 60;

const run = promisify(execFile);

/** A plugin as `pi-roam plugin list --json` reports it. */
export type ListedPlugin = { readonly name: string; readonly state: string; readonly on: boolean };

/** A running server. */
export type PiServer = {
	readonly port: number;
	/** `http://127.0.0.1:<port>`. */
	readonly origin: string;
	/** The server's data and config directory (`--dir`). */
	readonly dir: string;
	/** A folder of the server's own for projects to work in. */
	readonly workFolder: string;
	/** A new one-time owner link, as `pi-roam start` prints it; it replaces the one before, and lasts 10 minutes while the server runs. */
	ownerLink(): Promise<string>;
	/** The server process's id, as `pi-roam status` says it now. */
	pid(): Promise<number>;
	/** The plugins the server has, as its command lists them. */
	plugins(): Promise<readonly ListedPlugin[]>;
	/** Advertises a loopback proxy through Pi's public-address registry. */
	advertiseProxy(origin: string): Promise<void>;
	/** Ends the server process with SIGKILL; resolves once the supervisor's new one answers on the port. */
	kill9(): Promise<void>;
	/** Stops the server and starts it again on the same directory and port. */
	restart(): Promise<void>;
	/** Stops the server and removes everything it had; safe to call twice. */
	stop(): Promise<void>;
};

/** What a server needs to know of the scripted model. */
export type ServerModel = { readonly baseUrl: string };

/** Starts a server using `model`, installing from `install.source` if given or from a copy of the checkout. */
export async function startServer({
	name,
	model,
	install,
}: {
	name: string;
	model: ServerModel;
	install?: { source: string; registry?: string };
}): Promise<PiServer> {
	// `realpath`: macOS's temporary directory is behind a symbolic link, and Pi reports the resolved path.
	const root = await realpath(await mkdtemp(join(tmpdir(), `peers-${name}-`)));
	const dir = join(root, "pi");
	const home = join(root, "home");
	const workFolder = join(root, "work");
	const source = join(root, "plugin");
	// Beside the server's folder, not in it: Pi makes sockets below the temporary directory, and a socket's path must be short.
	const temporary = await mkdtemp(join(tmpdir(), "pt-"));
	// Only these: a person's own Pi, its family folder, their settings and their provider keys all stay out.
	const env = {
		PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
		HOME: home,
		TMPDIR: temporary,
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		...(install?.registry === undefined ? {} : { npm_config_registry: install.registry }),
	};
	const pi = async (...args: string[]): Promise<string> => {
		try {
			const { stdout } = await run(process.execPath, [CLI, ...args, "--dir", dir], {
				env,
				cwd: root,
				timeout: COMMAND_MS,
			});
			return stdout;
		} catch (error) {
			// `pi-roam` says why it refused on its standard output, which the error's message leaves out.
			const said = typeof error === "object" && error !== null && "stdout" in error ? String(error.stdout) : "";
			throw new Error(`pi-roam ${args.join(" ")} failed:\n${said}`, { cause: error });
		}
	};
	const log = async (): Promise<string> => {
		const text = await readFile(join(dir, "logs", "server.log"), "utf8").catch((error: unknown) => String(error));
		return text.split("\n").slice(-LOG_LINES).join("\n");
	};
	const failed = async (what: string, cause: unknown): Promise<Error> =>
		new Error(`${what} (server ${name})\n--- server log ---\n${await log()}`, { cause });

	const processOf = async (label: "pid" | "supervisor"): Promise<number> => {
		const status = await pi("status");
		const found = new RegExp(`^\\s+${label}\\s+(\\d+)$`, "m").exec(status)?.[1];
		if (found === undefined) throw new Error(`no ${label} in pi-roam status:\n${status}`);
		return Number(found);
	};
	const pid = (): Promise<number> => processOf("pid");

	// Set before the first `start`: `stop` refuses a folder Pi never made its own.
	let begun = false;
	let stopped: Promise<void> | undefined;
	const shutDown = async (): Promise<void> => {
		// `stop` returns once the server is gone, and ends the supervisor with it. A failure leaves the folder, which then holds what a person needs to find the processes.
		if (begun) {
			await pi("stop").catch(async (error: unknown) => {
				throw await failed(`pi-roam stop failed, ${root} is left behind`, error);
			});
		}
		await rm(root, { recursive: true, force: true });
		await rm(temporary, { recursive: true, force: true });
	};
	const stop = (): Promise<void> => {
		stopped ??= shutDown();
		return stopped;
	};

	try {
		for (const folder of [dir, home, workFolder]) await mkdir(folder, { mode: 0o700 });
		await writeFile(
			join(dir, "models.json"),
			JSON.stringify({
				providers: {
					scripted: {
						api: "openai-completions",
						baseUrl: model.baseUrl,
						apiKey: "scripted",
						models: [{ id: "scripted-model" }],
					},
				},
			}),
		);
		await writeFile(
			join(dir, "pi.json"),
			JSON.stringify({
				kinds: {
					"pi.sessions.defaults": {
						value: {
							model: {
								provider: { thing: "pi.providers.compatible:scripted" },
								model: "scripted-model",
								thinking: "off",
							},
						},
					},
				},
			}),
		);
		if (install === undefined) {
			// Pi refuses a plugin source that holds one of its own plugin folders, which the checkout does under node_modules.
			await cp(REPOSITORY, source, {
				recursive: true,
				filter: (path) => !["node_modules", ".git"].includes(basename(path)),
			});
			// Pi takes dependencies from beside a folder source without installing them.
			for (const dependency of await dependencies(REPOSITORY)) {
				await cp(join(REPOSITORY, dependency), join(source, dependency), { recursive: true });
			}
		}
		const port = await freePort();
		begun = true;
		await pi("start", "--port", String(port));
		await pi("plugin", "install", install?.source ?? source, "--yes");
		const origin = `http://127.0.0.1:${port}`;

		return {
			port,
			origin,
			dir,
			workFolder,
			ownerLink: async () => {
				// `start` leaves a running server as it is and prints a new link.
				const printed = await pi("start", "--port", String(port));
				const link = /Open (http:\/\/\S+#\S+)/.exec(printed)?.[1];
				if (link === undefined) throw new Error(`pi-roam start printed no owner link:\n${printed}`);
				return link;
			},
			pid,
			stop,
			plugins: async () => listedPlugins(await pi("plugin", "list", "--json")),
			advertiseProxy: async (origin) => {
				const fixture = join(root, "proxy-address");
				await mkdir(fixture);
				await writeFile(
					join(fixture, "plugin.json"),
					JSON.stringify({
						name: "mearman.peers-test-address",
						version: "0.1.0",
						title: "Test proxy address",
						description: "Advertises the loopback proxy used by the link tests.",
					}),
				);
				await writeFile(
					join(fixture, "server.ts"),
					`import { defineFacet } from "@earendil-works/pi-roam/v1";
import { PublicAddresses } from "@earendil-works/pi-roam/v1/server";

export default defineFacet((_host, self) => {
	self.contribute(PublicAddresses, { kind: "host", origin: ${JSON.stringify(origin)} });
});
`,
				);
				await pi("plugin", "install", fixture, "--yes");
			},
			restart: async () => {
				try {
					await pi("restart", "--port", String(port));
				} catch (error) {
					throw await failed("pi-roam restart failed", error);
				}
			},
			kill9: async () => {
				const killed = await pid();
				process.kill(killed, "SIGKILL");
				const deadline = Date.now() + RECOVERY_MS;
				let last: unknown;
				while (Date.now() < deadline) {
					try {
						// `status` fails or names no pid while the supervisor has no server up yet.
						if ((await pid()) !== killed) {
							await fetch(origin);
							return;
						}
					} catch (error) {
						last = error;
					}
					await sleep(POLL_MS);
				}
				throw await failed(`no new server ${RECOVERY_MS} ms after kill -9`, last);
			},
		};
	} catch (error) {
		const cause = await failed("the server did not start", error);
		await stop().catch((stopping: unknown) => {
			throw new AggregateError([cause, stopping], "the server did not start, and did not stop");
		});
		throw cause;
	}
}

function listedPlugins(json: string): readonly ListedPlugin[] {
	const listed: unknown = JSON.parse(json);
	if (typeof listed !== "object" || listed === null || !("plugins" in listed) || !Array.isArray(listed.plugins)) {
		throw new Error(`no plugins in pi-roam plugin list: ${json}`);
	}
	return listed.plugins.map((plugin: unknown) => {
		if (
			typeof plugin !== "object" ||
			plugin === null ||
			!("name" in plugin && typeof plugin.name === "string") ||
			!("state" in plugin && typeof plugin.state === "string") ||
			!("switch" in plugin && typeof plugin.switch === "object" && plugin.switch !== null) ||
			!("kind" in plugin.switch)
		) {
			throw new Error(`an unexpected plugin in pi-roam plugin list: ${JSON.stringify(plugin)}`);
		}
		// A required plugin has no switch to turn and is always on.
		const on = plugin.switch.kind === "required" || ("on" in plugin.switch && plugin.switch.on === true);
		return { name: plugin.name, state: plugin.state, on };
	});
}

/** A port on loopback nothing listens on now. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("no port");
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return address.port;
}
