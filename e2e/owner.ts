// Runs code on a server as its owner, signed in the way their browser is: the owner link redeemed once, its token carried on a Chord link over `/chord`.

import {
	BACKGROUND_CONTEXT,
	type Ctx,
	createHost,
	LINK_PROTOCOL,
	type PiRoamPrincipal,
	TOKEN_PROTOCOL,
	webSocketLink,
} from "@earendil-works/pi-roam/v1";
import type { PiServer } from "./server.ts";

// One redemption per server: the link works once, and the token it gives lasts.
const tokens = new WeakMap<PiServer, Promise<string>>();

async function redeem(server: PiServer, link: string): Promise<string> {
	const url = new URL(link);
	// Owner administration stays available even when the advertised proxy is cut.
	const response = await fetch(new URL(url.pathname, server.origin), {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ token: url.hash.slice(1) }),
	});
	const answer: unknown = await response.json();
	if (typeof answer !== "object" || answer === null || !("token" in answer) || typeof answer.token !== "string") {
		throw new Error(`the owner link gave no token: ${response.status} ${JSON.stringify(answer)}`);
	}
	return answer.token;
}

/** Runs `fn` as the server's owner, over a link of its own that is closed when `fn` is done. */
export async function asOwner<T>(server: PiServer, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	let token = tokens.get(server);
	if (token === undefined) {
		// The link is asked for only now: a server forgets it when it restarts.
		token = server.ownerLink().then((link) => redeem(server, link));
		tokens.set(server, token);
	}
	const socket = new WebSocket(`ws://127.0.0.1:${server.port}/chord`, [
		LINK_PROTOCOL,
		`${TOKEN_PROTOCOL}${await token}`,
	]);
	const client = createHost<PiRoamPrincipal>({ onError: (error) => console.error("client:", error) });
	try {
		client.connect(webSocketLink(socket), { principal: { kind: "server" } }, BACKGROUND_CONTEXT);
		await client.load([], BACKGROUND_CONTEXT);
		return await client.root(fn, BACKGROUND_CONTEXT);
	} finally {
		await client.close(BACKGROUND_CONTEXT);
		socket.close();
	}
}
