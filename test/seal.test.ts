import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fromBase64url, toBase64url } from "../src/core/bytes.ts";
import { CoreError } from "../src/core/error.ts";
import { openAnswer, openRequest, readEnvelope, sealAnswer, sealRequest } from "../src/core/seal.ts";

/**
 * Fixed vectors generated with Python cryptography 48.0.0.
 *
 * @example
 * ```python
 * from base64 import urlsafe_b64encode
 * from cryptography.hazmat.primitives import hashes
 * from cryptography.hazmat.primitives.ciphers.aead import AESGCM
 * from cryptography.hazmat.primitives.kdf.hkdf import HKDF
 *
 * key = bytes(range(32))
 * link = bytes(range(32, 48))
 * request_salt = bytes(range(48, 80))
 * answer_salt = bytes(range(80, 112))
 * for direction, salt, aad, plaintext in (
 *     (b'request', request_salt, b'1|request|' + link, '{"text":"café"}'.encode()),
 *     (b'answer', answer_salt, b'1|answer|' + link + b'|' + request_salt, b'{"ok":true}'),
 * ):
 *     derived = HKDF(hashes.SHA256(), 32, salt, b'mearman.peers/1 ' + direction).derive(key)
 *     box = AESGCM(derived).encrypt(bytes(12), plaintext, aad)
 *     print(*(urlsafe_b64encode(field).rstrip(b'=').decode() for field in (salt, box)))
 * print(urlsafe_b64encode(link).rstrip(b'=').decode())
 * ```
 */
const key = Uint8Array.from({ length: 32 }, (_, index) => index);
const request = {
	v: 1,
	link: "ICEiIyQlJicoKSorLC0uLw",
	salt: "MDEyMzQ1Njc4OTo7PD0-P0BBQkNERUZHSElKS0xNTk8",
	box: "O69SHrxywprstk7meuaMZ2hd-e7xG49MxX6VhcffkVE",
};
const answer = {
	v: 1,
	salt: "UFFSU1RVVldYWVpbXF1eX2BhYmNkZWZnaGlqa2xtbm8",
	box: "2q7I9ZMmmUqBd5I7jTbxXp97v7egCvR7YYtw",
};
const link = fromBase64url(request.link);
const requestSalt = fromBase64url(request.salt);

function changed(bytes: Uint8Array, index = 0): Uint8Array {
	const copy = bytes.slice();
	const byte = copy[index];
	assert(byte !== undefined);
	copy[index] = byte ^ 1;
	return copy;
}

function changedField(text: string, index?: number): string {
	return toBase64url(changed(fromBase64url(text), index));
}

function notOurs(error: unknown): boolean {
	return (
		error instanceof CoreError &&
		error.code === "not-ours" &&
		error.message === "not ours" &&
		error.cause === undefined
	);
}

describe("Q1 protected end to end", () => {
	it("opens the independent request vector", () => {
		assert.deepEqual(openRequest(key, request), { value: { text: "café" }, salt: requestSalt });
	});

	it("opens the independent answer vector", () => {
		assert.deepEqual(openAnswer(key, link, requestSalt, answer), { ok: true });
	});

	it("round-trips a request and answer as JSON", () => {
		const value = [null, false, 42, { text: "café" }];
		const sent = sealRequest(key, link, value);
		const received = openRequest(key, JSON.parse(JSON.stringify(sent.message)));
		assert.deepEqual(received, { value, salt: sent.salt });
		assert.equal(sent.message.link, request.link);
		assert.equal(sent.message.salt, toBase64url(sent.salt));
		const response = sealAnswer(key, link, received.salt, value);
		assert.deepEqual(openAnswer(key, link, sent.salt, JSON.parse(JSON.stringify(response))), value);
		assert.deepEqual(Object.keys(response).sort(), ["box", "salt", "v"]);
		assert.equal(fromBase64url(response.salt).length, 32);
	});

	for (const [field, message] of Object.entries({
		v: { ...request, v: 2 },
		link: { ...request, link: changedField(request.link) },
		salt: { ...request, salt: changedField(request.salt) },
		ciphertext: { ...request, box: changedField(request.box) },
		tag: { ...request, box: changedField(request.box, fromBase64url(request.box).length - 1) },
	})) {
		it(`refuses a request with its ${field} changed`, () => {
			assert.throws(() => openRequest(key, message), notOurs);
		});
	}

	for (const [field, message] of Object.entries({
		v: { ...answer, v: 2 },
		salt: { ...answer, salt: changedField(answer.salt) },
		ciphertext: { ...answer, box: changedField(answer.box) },
		tag: { ...answer, box: changedField(answer.box, fromBase64url(answer.box).length - 1) },
	})) {
		it(`refuses an answer with its ${field} changed`, () => {
			assert.throws(() => openAnswer(key, link, requestSalt, message), notOurs);
		});
	}

	it("refuses an answer to another request or link", () => {
		assert.throws(() => openAnswer(key, link, changed(requestSalt), answer), notOurs);
		assert.throws(() => openAnswer(key, changed(link), requestSalt, answer), notOurs);
	});

	it("refuses messages moved to the other direction's envelope", () => {
		assert.throws(
			() => openAnswer(key, link, requestSalt, { v: request.v, salt: request.salt, box: request.box }),
			notOurs,
		);
		assert.throws(() => openRequest(key, { ...answer, link: request.link }), notOurs);
	});

	it("uses a different salt for each of 10,000 seals", () => {
		const salts = new Set<string>();
		for (let pair = 0; pair < 5_000; pair++) {
			const sealed = sealRequest(key, link, null);
			salts.add(sealed.message.salt);
			salts.add(sealAnswer(key, link, sealed.salt, null).salt);
		}
		assert.equal(salts.size, 10_000);
	});
});

describe("Q5 uniform refusals", () => {
	it("reports the same error for bad keys, lengths and wire shapes", () => {
		for (const wrongKey of [changed(key), key.slice(1)]) {
			assert.throws(() => openRequest(wrongKey, request), notOurs);
			assert.throws(() => openAnswer(wrongKey, link, requestSalt, answer), notOurs);
		}
		assert.throws(() => openAnswer(key, link.slice(1), requestSalt, answer), notOurs);
		assert.throws(() => openAnswer(key, link, requestSalt.slice(1), answer), notOurs);
		assert.throws(() => openRequest(key, { ...request, box: "secret=" }), notOurs);
		assert.throws(() => openAnswer(key, link, requestSalt, { ...answer, salt: "secret=" }), notOurs);
		assert.throws(() => openRequest(key, null), notOurs);
		assert.throws(() => openAnswer(key, link, requestSalt, request), notOurs);
	});
});

describe("reading incoming envelopes", () => {
	const redemption = { v: 1, offer: request.link, salt: request.salt, box: request.box };
	it("decodes the fields of a sealed request", () => {
		assert.deepEqual(readEnvelope(request), {
			kind: "sealed",
			link,
			salt: requestSalt,
			box: fromBase64url(request.box),
		});
	});

	it("decodes a redemption envelope without opening its box", () => {
		assert.deepEqual(readEnvelope(redemption), {
			kind: "redemption",
			offer: link,
			salt: requestSalt,
			box: fromBase64url(request.box),
		});
	});

	it("recognises another version before interpreting the other fields", () => {
		assert.deepEqual(readEnvelope({ v: 2, future: true }), { kind: "other-version", version: 2 });
	});

	it("rejects invalid versions, ids, salts, boxes and outer fields", () => {
		for (const malformed of [
			null,
			[],
			{ ...request, v: "1" },
			{ ...request, v: 0 },
			{ ...request, v: 1.5 },
			{ ...request, link: "AA" },
			{ ...redemption, offer: 123 },
			{ ...request, salt: "AA" },
			{ ...request, box: "AA" },
			{ ...request, box: `${request.box}=` },
			{ ...request, offer: request.link },
			{ ...redemption, pub: request.salt },
			answer,
		]) {
			assert.deepEqual(readEnvelope(malformed), { kind: "malformed" });
		}
	});
});
