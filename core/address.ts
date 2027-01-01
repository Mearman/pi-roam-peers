// Which addresses a link may be given: encrypted and checked against the host's name, or this machine's own.

import { CoreError } from "./error.ts";
import { MAX_ADDRESS_LENGTH } from "./limits.ts";

/** Where a server is reached. */
export interface Address {
	/** The scheme, host and port, as `URL` writes an origin. */
	origin: string;
}

// Judged on the text as written, because `URL` drops or repairs much of what must be refused: tabs and newlines, backslashes, missing or extra slashes, dot segments and an empty user, query or fragment.
const WRITTEN = /^https?:\/\/[^/\\?#@\s\p{Cc}]+\/?$/iu;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The address `text` names. Throws `CoreError("bad-address")` for anything but `https://host[:port]`, or `http://` to `localhost`, `127.0.0.1` or `[::1]`, of at most 300 characters. */
export function parseAddress(text: string): Address {
	if (text.length > MAX_ADDRESS_LENGTH || !WRITTEN.test(text) || !URL.canParse(text))
		throw new CoreError("bad-address");
	const url = new URL(text);
	// The origin can be longer than the text, as a name outside ASCII is, and must itself parse again.
	if (url.origin.length > MAX_ADDRESS_LENGTH) throw new CoreError("bad-address");
	const address = { origin: url.origin };
	if (url.protocol === "http:" && !isLoopback(address)) throw new CoreError("bad-address");
	return address;
}

/** Whether `address` names this machine: `localhost`, `127.0.0.1` or `[::1]`. */
export function isLoopback(address: Address): boolean {
	return LOOPBACK_HOSTS.has(new URL(address.origin).hostname);
}
