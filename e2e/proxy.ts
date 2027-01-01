// A proxy on loopback between two servers that can lose, refuse or delay what passes, as a network does.

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

export type Proxy = {
	/** Where to send what is meant for the target. */
	readonly origin: string;
	/** Loses the answers of the next `count` requests: each reaches the target, then its connection is cut. */
	dropAnswers(count: number): void;
	/** Refuses every connection, and cuts those open, until `mend`. */
	cut(): void;
	mend(): void;
	/** Holds every request from now on for `ms` before passing it on; 0 ends it. */
	delay(ms: number): void;
	/** The requests passed on to the target, oldest first. */
	seen(): readonly { readonly method: string; readonly path: string }[];
	close(): Promise<void>;
};

/** Starts a proxy to `target`, an `http:` origin. */
export async function proxy(target: string): Promise<Proxy> {
	const to = new URL(target);
	const sockets = new Set<Socket>();
	const passed: { method: string; path: string }[] = [];
	let dropping = 0;
	let isCut = false;
	let delayMs = 0;

	const forward = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
		const body = await buffer(request);
		if (delayMs > 0) await sleep(delayMs);
		// A connection cut while the request waited takes the request with it.
		if (request.socket.destroyed) return;
		const { method = "GET", url = "/" } = request;
		passed.push({ method, path: url });
		const drop = dropping > 0;
		if (drop) dropping -= 1;
		const answer = await new Promise<IncomingMessage>((resolve, reject) => {
			httpRequest(
				{
					host: to.hostname,
					port: to.port,
					method,
					path: url,
					// Pi refuses a host name it does not know.
					headers: { ...request.headers, host: to.host },
				},
				resolve,
			)
				.once("error", reject)
				.end(body);
		});
		if (drop) {
			// Read whole first, so the target has done all it does before the answer is lost.
			for await (const _ of answer);
			request.socket.destroy();
			return;
		}
		response.writeHead(answer.statusCode ?? 502, answer.headers);
		await pipeline(answer, response);
	};

	const server = createServer((request, response) => {
		// A target that is down or restarting is a lost connection to whoever asked.
		forward(request, response).catch(() => request.socket.destroy());
	});
	server.on("connection", (socket) => {
		if (isCut) {
			socket.destroy();
			return;
		}
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("the proxy has no port");

	return {
		origin: `http://127.0.0.1:${address.port}`,
		dropAnswers(count) {
			dropping = count;
		},
		cut() {
			isCut = true;
			for (const socket of sockets) socket.destroy();
		},
		mend() {
			isCut = false;
		},
		delay(ms) {
			delayMs = ms;
		},
		seen: () => [...passed],
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}
