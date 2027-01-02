// `src/core/address.ts`: which addresses a link may be given.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isLoopback, parseAddress } from "../src/core/address.ts";
import { CoreError } from "../src/core/error.ts";

const badAddress = (error: unknown) => error instanceof CoreError && error.code === "bad-address";

const ACCEPTED: ReadonlyArray<readonly [string, string]> = [
	["https://pi.example", "https://pi.example"],
	["https://pi.example/", "https://pi.example"],
	["HTTPS://PI.Example:443", "https://pi.example"],
	["https://pi.example:8443", "https://pi.example:8443"],
	["https://192.0.2.7", "https://192.0.2.7"],
	["https://[2001:db8::1]:8443", "https://[2001:db8::1]:8443"],
	["https://localhost", "https://localhost"],
	["http://localhost", "http://localhost"],
	["http://localhost:8080/", "http://localhost:8080"],
	["http://127.0.0.1:1", "http://127.0.0.1:1"],
	["http://[::1]:8080", "http://[::1]:8080"],
	[`https://${"a".repeat(292)}`, `https://${"a".repeat(292)}`],
];

const REFUSED: ReadonlyArray<readonly [string, string]> = [
	["plain HTTP to another machine", "http://pi.example"],
	["plain HTTP on a private network", "http://192.168.1.10"],
	["plain HTTP on a tailnet", "http://100.64.0.1"],
	["plain HTTP to another loopback address", "http://127.0.0.2"],
	["plain HTTP to a name under localhost", "http://pi.localhost"],
	["plain HTTP to a name that starts like localhost", "http://localhost.example"],
	["plain HTTP to an IPv6 address that is not loopback", "http://[::2]"],
	["another scheme", "ftp://pi.example"],
	["a WebSocket scheme", "wss://pi.example"],
	["no scheme", "pi.example"],
	["a host and port with no scheme", "localhost:8080"],
	["a scheme with no slashes", "https:pi.example"],
	["a third slash", "https:///pi.example"],
	["backslashes", "https:\\\\pi.example"],
	["a backslash path", "https://pi.example\\x"],
	["a user", "https://me@pi.example"],
	["a user and password", "https://me:word@pi.example"],
	["an empty user", "https://@pi.example"],
	["a path", "https://pi.example/x"],
	["two slashes", "https://pi.example//"],
	["a dot path", "https://pi.example/."],
	["an encoded dot path", "https://pi.example/%2e%2e"],
	["a query", "https://pi.example?a=1"],
	["an empty query", "https://pi.example/?"],
	["a fragment", "https://pi.example#a"],
	["an empty fragment", "https://pi.example/#"],
	["an empty host", "https://"],
	["a port with no host", "https://:443"],
	["a port out of range", "https://pi.example:65536"],
	["a port that is no number", "https://pi.example:x"],
	["leading white space", " https://pi.example"],
	["trailing white space", "https://pi.example "],
	["white space inside", "https://pi. example"],
	["a tab inside", "https://pi.\texample"],
	["a newline inside", "https://pi.\nexample"],
	["a no-break space", "https://pi.example\u00a0"],
	["a leading control character", "\u0000https://pi.example"],
	["a trailing control character", "https://pi.example\u0001"],
	["a character no host holds", "https://pi<example"],
	["more than 300 characters", `https://${"a".repeat(293)}`],
	["an origin longer than 300 characters once written out", `https://${"ü.".repeat(100)}example`],
	["nothing", ""],
];

describe("Q9: an address is encrypted and name-checked, or this machine's own", () => {
	for (const [text, origin] of ACCEPTED) {
		it(`Q9 accepts ${text.slice(0, 40)}`, () => {
			assert.deepEqual(parseAddress(text), { origin });
		});
	}
	for (const [what, text] of REFUSED) {
		it(`Q9 refuses ${what}`, () => {
			assert.throws(() => parseAddress(text), badAddress);
		});
	}
	it("keeps the input out of its message", () => {
		assert.throws(
			() => parseAddress("https://me:hunter2@pi.example"),
			(error: unknown) => badAddress(error) && !String(error).includes("hunter2"),
		);
	});
	it("Q9 knows the three names of this machine", () => {
		for (const text of ["http://localhost:1", "https://127.0.0.1", "http://[::1]"]) {
			assert.equal(isLoopback(parseAddress(text)), true, text);
		}
		for (const text of ["https://pi.example", "https://127.0.0.2", "https://[::2]"]) {
			assert.equal(isLoopback(parseAddress(text)), false, text);
		}
	});
});
