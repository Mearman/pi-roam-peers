// Bytes as codes and messages write them.

import { randomBytes as randomBuffer, timingSafeEqual } from "node:crypto";
import { CoreError } from "./error.ts";

/** `bytes` in base64url without padding. */
export function toBase64url(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64url");
}

/**
 * The bytes `text` writes in base64url without padding.
 *
 * Throws `CoreError("bad-encoding")` unless `text` is exactly what `toBase64url` writes for them, and, with `length` given, unless they are that many.
 */
export function fromBase64url(text: string, length?: number): Uint8Array {
	// Node skips what it cannot read, so only writing the result again shows that nothing was skipped.
	const bytes = new Uint8Array(Buffer.from(text, "base64url"));
	if (toBase64url(bytes) !== text || (length !== undefined && bytes.length !== length)) {
		throw new CoreError("bad-encoding");
	}
	return bytes;
}

/** `length` random bytes fit for keys. */
export function randomBytes(length: number): Uint8Array {
	return new Uint8Array(randomBuffer(length));
}

/** Whether `a` and `b` hold the same bytes, in a time that depends on their lengths and not on their contents. */
export function equal(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && timingSafeEqual(a, b);
}
