// `src/core/bytes.ts`: base64url as the codes and messages write it, random bytes and their comparison.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { equal, fromBase64url, randomBytes, toBase64url } from "../src/core/bytes.ts";
import { CoreError } from "../src/core/error.ts";

const badEncoding = (error: unknown) => error instanceof CoreError && error.code === "bad-encoding";

describe("base64url", () => {
	it("writes the URL alphabet without padding", () => {
		assert.equal(toBase64url(new Uint8Array([0xfb, 0xff, 0xbf, 0x00])), "-_-_AA");
		assert.equal(toBase64url(new Uint8Array(0)), "");
	});
	it("reads back what it wrote, at every remainder of three", () => {
		for (let length = 0; length < 70; length++) {
			const bytes = randomBytes(length);
			assert.deepEqual(fromBase64url(toBase64url(bytes), length), bytes);
		}
	});
	it("answers a plain array that shares no memory", () => {
		const bytes = fromBase64url("AAAA");
		assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype);
		assert.equal(bytes.buffer.byteLength, 3);
	});
	for (const [what, text] of [
		["padding", "AA=="],
		["the other alphabet's plus", "+_-_"],
		["the other alphabet's slash", "-/-_"],
		["white space", "AAA A"],
		["a newline at the end", "AAAA\n"],
		["a character outside any alphabet", "AA.A"],
		["a lone last character", "AAAAA"],
		["unused bits set", "AB"],
	] as const) {
		it(`refuses ${what}`, () => {
			assert.throws(() => fromBase64url(text), badEncoding);
		});
	}
	it("refuses another length than the one asked for", () => {
		const text = toBase64url(randomBytes(16));
		assert.throws(() => fromBase64url(text, 15), badEncoding);
		assert.throws(() => fromBase64url(text, 17), badEncoding);
	});
	it("keeps the input out of its message", () => {
		assert.throws(
			() => fromBase64url("secret="),
			(error: unknown) => badEncoding(error) && !String(error).includes("secret"),
		);
	});
});

describe("random bytes", () => {
	it("answers as many as asked, differing from call to call", () => {
		const bytes = randomBytes(32);
		assert.equal(bytes.length, 32);
		assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype);
		assert.notDeepEqual(randomBytes(32), bytes);
	});
});

describe("comparing bytes", () => {
	it("tells equal from unequal, whatever the lengths", () => {
		assert.equal(equal(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
		assert.equal(equal(new Uint8Array([1, 2]), new Uint8Array([1, 3])), false);
		assert.equal(equal(new Uint8Array([1, 2]), new Uint8Array([1])), false);
		assert.equal(equal(new Uint8Array(0), new Uint8Array(0)), true);
	});
});
