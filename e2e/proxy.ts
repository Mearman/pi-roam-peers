// A proxy on loopback between two servers that can lose, refuse or delay what passes, as a network does.

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

type Forwarded = { method: string; path: string; status?: number; dropped?: true; answerHeld?: true };
type Matches = (requestBytes: number) => boolean;

export type NetworkProxy = {
	/** Where to send what is meant for the target. */
	readonly origin: string;
	/** Loses the next `count` matching answers after their requests reach the target. */
	dropAnswers(count: number, matches?: Matches): void;
	/** Refuses every connection, and cuts those open, until `mend`. */
	cut(): void;
	mend(): void;
	/** Holds every request from now on for `ms` before passing it on; 0 ends it. */
	delay(ms: number): void;
	/** Holds matching requests before forwarding; returns a function that releases them. */
	hold(matches?: Matches): () => void;
	/** Holds one complete answer in transit, by its index in `seen()`; returns its release. */
	holdAnswer(index: number): () => void;
	/** The requests passed on to the target, oldest first. */
	seen(): readonly Readonly<Forwarded>[];
	close(): Promise<void>;
};

/** Starts a proxy to `target`, an `http:` origin. */
export async function proxy(target: string): Promise<NetworkProxy> {
	const to = new URL(target);
	const sockets = new Set<Socket>();
	const passed: Forwarded[] = [];
	let dropping = { remaining: 0, matches: (_bytes: number) => true };
	let isCut = false;
	let delayMs = 0;
	let held: { gate: Promise<void>; matches: Matches } | undefined;
	let heldAnswer: { index: number; gate: Promise<void> } | undefined;

	const forward = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
		const body = await buffer(request);
		if (held?.matches(body.byteLength)) await held.gate;
		if (delayMs > 0) await sleep(delayMs);
		// A connection cut while the request waited takes the request with it.
		if (request.socket.destroyed) return;
		const { method = "GET", url = "/" } = request;
		const entry: Forwarded = { method, path: url };
		const index = passed.length;
		passed.push(entry);
		const drop = dropping.remaining > 0 && dropping.matches(body.byteLength);
		if (drop) dropping.remaining -= 1;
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
		entry.status = answer.statusCode ?? 502;
		if (drop) {
			// Read whole first, so the target has done all it does before the answer is lost.
			for await (const _ of answer);
			entry.dropped = true;
			request.socket.destroy();
			return;
		}
		if (heldAnswer?.index === index) {
			const { gate } = heldAnswer;
			const bytes = await buffer(answer);
			entry.answerHeld = true;
			await gate;
			if (request.socket.destroyed) return;
			response.writeHead(answer.statusCode ?? 502, answer.headers);
			response.end(bytes);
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
		dropAnswers(count, matches = () => true) {
			dropping = { remaining: count, matches };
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
		hold(matches = () => true) {
			const gate = Promise.withResolvers<void>();
			held = { gate: gate.promise, matches };
			return () => {
				held = undefined;
				gate.resolve();
			};
		},
		holdAnswer(index) {
			const gate = Promise.withResolvers<void>();
			heldAnswer = { index, gate: gate.promise };
			return () => {
				heldAnswer = undefined;
				gate.resolve();
			};
		},
		seen: () => passed.map((entry) => ({ ...entry })),
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}
