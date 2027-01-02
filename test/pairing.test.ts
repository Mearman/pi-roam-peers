import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAddress } from "../src/core/address.ts";
import { fromBase64url, toBase64url } from "../src/core/bytes.ts";
import type { Offer } from "../src/core/code.ts";
import { CoreError } from "../src/core/error.ts";
import { DEFAULT_LIMITS } from "../src/core/limits.ts";
import {
	answerRedemption,
	beginRedemption,
	finishRedemption,
	makePairingKey,
	readRedemption,
	sameRedemption,
} from "../src/core/pairing.ts";
import { sealRedemption } from "../src/core/seal.ts";

const bytes = (start: number, length: number): Uint8Array => Uint8Array.from({ length }, (_, index) => start + index);

function draws(...values: Uint8Array[]): (length: number) => Uint8Array {
	let next = 0;
	return (length) => {
		const value = values[next++];
		assert(value !== undefined);
		assert.equal(value.length, length);
		return value.slice();
	};
}

// Vectors produced with Python cryptography 48.0.0 (X25519PrivateKey, HKDF(SHA256) and AESGCM).
const callerPrivate = bytes(48, 32);
const receiverPrivate = bytes(80, 32);
const requestSalt = bytes(112, 32);
const answerSalt = bytes(144, 32);
const link = bytes(176, 16);
const callerPublic = "NOQtSvXvlKB6OoQgG4idTNGnQ8snsRtqEEOKj-uOWEc";
const receiverPublic = "OS0XSjizsb6vrx_oJIcIQcX6UxvG6v22QCwSRmRIjBw";
const requestVector = {
	v: 1,
	offer: "AAECAwQFBgcICQoLDA0ODw",
	salt: "cHFyc3R1dnd4eXp7fH1-f4CBgoOEhYaHiImKi4yNjo8",
	box: "T7HALVJT8pxL-o-JdvNx4f2t7sAkOJ2z4vBE4Fj9XVGor9isJs9Qe_Gz-j9ZUu10eYuG7Svm537A6FMPnFq3aHFjWGF-E1FYafzqU-wmFqgG3b8aqA",
};
const answerVector = {
	v: 1,
	salt: "kJGSk5SVlpeYmZqbnJ2en6ChoqOkpaanqKmqq6ytrq8",
	box: "f2KhN4lK7I57UsUPCBH_FCFvoIoF2iLZxmudXsneFS6zl1UWAXrZXqHmIchXsX_iLSWbyTVoYpDVz4AOQLYJuJxcqI_0wfPQCSZ9F2hbH46mtzJuHdjyAAicjdUfK7eg-jAuHDgCKX-Rbn0wq9a028fSLgj4LcpunAy0YGLV1djoyorwzG_A5D8R47bck0sBL_uZuHsIFnXblJgmU-c8G6eLC-xhuCEUU8_DQ8pkEa8Mtu1vIdlYTVpg1DezipepVlOmWVQ",
};
// This answer used the offer secret alone as HKDF input, with the correct salt, direction and associated data.
const secretOnlyBox =
	"vHC9PJeU3HQOQTVEnPEVG8lkar6-BuMLp3uyCU6jj34XtfnF9DiqQRgm1kKYZbCFCF01R8V-OmkQeEbiJJbdBoQDoSg0Ypu1ksUuxffKLn5OPdhAm0QP8d5WFIfJRBcHb3Mgkw0DDWw-CpIIN7ut122Nau9OIFbH3LN9ST6Cl_BNeSvIxi9sPqXO_5BIhq5KGm0O8kTaVbmkBpBJvhDQrGmZzdHNNawjiz4Quhnx1Xis_LpoW3CA0cIUjB3zvrKuVS-PBbc";
const expectedKey = "e94oL1bcdoLvz2pZjvv8VogAkVsc6-R24pmHHOZ5R6s";
const offer: Offer = {
	id: bytes(0, 16),
	secret: bytes(16, 32),
	key: fromBase64url(receiverPublic),
	addresses: [parseAddress("https://pi.example")],
	receiver: "Workstation",
	limits: DEFAULT_LIMITS,
	lifeDays: 3,
	versions: [1],
	codeExpiresAt: 1_800_000_600_000,
};
const initialTerms = { redeemedAt: 1_800_000_000_000, revision: 0, versions: [1] };
const terms = {
	limits: DEFAULT_LIMITS,
	expiresAt: 1_800_259_200_000,
	revision: 0,
	versions: [1],
};
const receiver = { ...offer, privateKey: receiverPrivate };

function begin(invitation = offer, privateKey = callerPrivate, salt = requestSalt): ReturnType<typeof beginRedemption> {
	return beginRedemption(invitation, draws(privateKey, salt), "Laptop");
}

function answer(message: unknown, invitation = receiver): ReturnType<typeof answerRedemption> {
	return answerRedemption(invitation, readRedemption(invitation, message), draws(link, answerSalt), initialTerms);
}

function changed(bytes: Uint8Array, index: number): Uint8Array {
	const next = bytes.slice();
	const byte = next[index];
	assert(byte !== undefined);
	next[index] = byte ^ 1;
	return next;
}

function notOurs(error: unknown): boolean {
	return (
		error instanceof CoreError &&
		error.code === "not-ours" &&
		error.message === "not ours" &&
		error.cause === undefined
	);
}

describe("F3/Q1/Q5 authenticated redemption", () => {
	it("agrees with the independent public key and sealed message vectors", () => {
		const pair = makePairingKey(draws(receiverPrivate));
		assert.deepEqual(pair, { privateKey: receiverPrivate, publicKey: offer.key });
		const { state, message } = begin();
		assert.deepEqual(message, requestVector);
		const redemption = readRedemption(offer, requestVector);
		assert.deepEqual(redemption.pub, fromBase64url(callerPublic));
		assert.equal(redemption.name, "Laptop");
		const sent = answerRedemption(receiver, redemption, draws(link, answerSalt), initialTerms);
		assert.deepEqual(sent.answer, answerVector);
		assert.deepEqual(finishRedemption(state, answerVector), {
			linkKey: sent.linkKey,
			link,
			receiver: "Workstation",
			...terms,
			version: 1,
		});
	});

	it("refuses any changed byte of a request or answer", () => {
		const { state } = begin();
		for (const field of ["offer", "salt", "box"] as const) {
			const contents = fromBase64url(requestVector[field]);
			for (let index = 0; index < contents.length; index++) {
				const message = { ...requestVector, [field]: toBase64url(changed(contents, index)) };
				assert.throws(() => readRedemption(offer, message), notOurs, `${field} byte ${index}`);
			}
		}
		for (const field of ["salt", "box"] as const) {
			const contents = fromBase64url(answerVector[field]);
			for (let index = 0; index < contents.length; index++) {
				const message = { ...answerVector, [field]: toBase64url(changed(contents, index)) };
				assert.throws(() => finishRedemption(state, message), notOurs, `${field} byte ${index}`);
			}
		}
		assert.throws(() => readRedemption(offer, { ...requestVector, v: 2 }), notOurs);
		assert.throws(() => finishRedemption(state, { ...answerVector, v: 2 }), notOurs);
		assert.throws(() => readRedemption(offer, { ...requestVector, name: "Laptop" }), notOurs);
		assert.throws(() => finishRedemption(state, { ...answerVector, link: toBase64url(link) }), notOurs);
	});

	it("refuses the wrong code on either side and an answer for a different request", () => {
		const wrong = { ...offer, secret: changed(offer.secret, 0) };
		assert.throws(() => readRedemption(wrong, requestVector), notOurs);
		assert.throws(() => finishRedemption(begin(wrong).state, answerVector), notOurs);
		assert.throws(
			() => finishRedemption(begin(offer, callerPrivate, changed(requestSalt, 0)).state, answerVector),
			notOurs,
		);
		assert.throws(() => finishRedemption(begin({ ...offer, id: changed(offer.id, 0) }).state, answerVector), notOurs);
	});

	it("refuses authenticated requests with invalid names or public key encodings", () => {
		for (const fields of [
			{ pub: callerPublic, name: "" },
			{ pub: callerPublic, name: "line\nbreak" },
			{ pub: `${callerPublic}=`, name: "Laptop" },
			{ pub: toBase64url(new Uint8Array(31)), name: "Laptop" },
			{ pub: callerPublic, name: "Laptop", extra: true },
		]) {
			const message = sealRedemption(offer.secret, offer.id, requestSalt, fields);
			assert.throws(() => readRedemption(offer, message), notOurs);
		}
	});
});

describe("F4 fresh link key", () => {
	it("agrees with the independent link key vector on both sides", () => {
		const { state, message } = begin();
		const sent = answer(message);
		assert.equal(toBase64url(sent.linkKey), expectedKey);
		assert.deepEqual(finishRedemption(state, sent.answer).linkKey, sent.linkKey);
	});

	it("changes the key with a fresh caller or receiver private key", () => {
		const original = begin();
		const first = answer(original.message);
		const otherCaller = begin(offer, changed(callerPrivate, 10), changed(requestSalt, 0));
		const second = answer(otherCaller.message);
		assert.notDeepEqual(second.linkKey, first.linkKey);
		assert.deepEqual(finishRedemption(otherCaller.state, second.answer).linkKey, second.linkKey);

		const otherPair = makePairingKey(draws(changed(receiverPrivate, 10)));
		const otherOffer = { ...offer, key: otherPair.publicKey };
		const caller = begin(otherOffer);
		assert.deepEqual(caller.message, original.message);
		const third = answer(caller.message, { ...otherOffer, privateKey: otherPair.privateKey });
		assert.notDeepEqual(third.linkKey, first.linkKey);
		assert.deepEqual(finishRedemption(caller.state, third.answer).linkKey, third.linkKey);
		assert.throws(() => finishRedemption(caller.state, first.answer), notOurs);
		assert.throws(
			() => finishRedemption({ ...original.state, privateKey: otherCaller.state.privateKey }, first.answer),
			notOurs,
		);
	});

	it("refuses an answer sealed without the shared secret even with the right code and request salt", () => {
		assert.throws(() => finishRedemption(begin().state, { ...answerVector, box: secretOnlyBox }), notOurs);
	});

	it("refuses low-order public keys on both sides", () => {
		const zero = new Uint8Array(32);
		const recv = sealRedemption(offer.secret, offer.id, requestSalt, { pub: toBase64url(zero), name: "Laptop" });
		assert.throws(() => answer(recv), notOurs);
		assert.throws(() => finishRedemption(begin({ ...offer, key: zero }).state, answerVector), notOurs);
	});
});

describe("F5 retry after a lost answer", () => {
	it("keeps the exact request through a restart and recognises it for the stored answer", () => {
		const { state, message } = begin();
		const first = readRedemption(offer, message);
		const stored = answerRedemption(receiver, first, draws(link, answerSalt), initialTerms);
		const restored: unknown = JSON.parse(JSON.stringify(state));
		assert.deepStrictEqual(restored, state);
		const repeat = readRedemption(offer, restored.message);
		assert(sameRedemption(first.message, repeat.message));
		assert.deepEqual(restored.message, message);
		assert.deepEqual(finishRedemption(restored, stored.answer).linkKey, stored.linkKey);
	});

	it("treats another salt, box or offer as a different redemption even with the same caller key", () => {
		const first = readRedemption(offer, begin().message);
		const freshSalt = readRedemption(offer, begin(offer, callerPrivate, changed(requestSalt, 0)).message);
		assert.deepEqual(freshSalt.pub, first.pub);
		assert.equal(sameRedemption(first.message, freshSalt.message), false);
		assert.equal(sameRedemption(first.message, { ...first.message, box: answerVector.box }), false);
		assert.equal(
			sameRedemption(first.message, { ...first.message, offer: toBase64url(changed(offer.id, 0)) }),
			false,
		);
	});
});

describe("Q8 chooses a version before sending", () => {
	it("uses the highest version spoken by both sides", () => {
		assert.equal(begin({ ...offer, versions: [3, 2, 1] }).message.v, 1);
	});

	it("refuses an offer with no common version before drawing any random bytes", () => {
		assert.throws(
			() => beginRedemption({ ...offer, versions: [3, 2] }, draws(), "Laptop"),
			(error: unknown) => error instanceof CoreError && error.code === "code-version",
		);
	});
});
