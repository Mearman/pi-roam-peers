import { createPrivateKey, createPublicKey, diffieHellman, hkdfSync, type KeyObject } from "node:crypto";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { equal, fromBase64url, toBase64url } from "./bytes.ts";
import type { Offer } from "./code.ts";
import { CoreError } from "./error.ts";
import { isHighestFirst, NameSchema } from "./limits.ts";
import {
	openRedemption,
	openRedemptionAnswer,
	type SealedAnswer,
	type SealedRedemption,
	sealRedemption,
	sealRedemptionAnswer,
} from "./seal.ts";
import { type Terms, TermsSchema, VERSION, VERSIONS } from "./wire.ts";

const KEY_BYTES = 32;
const ZERO_KEY = new Uint8Array(KEY_BYTES);
const SALT_BYTES = 32;
const ID_BYTES = 16;
const DAY_MS = 24 * 60 * 60 * 1000;
// DER wrappers for raw X25519 keys (RFC 8410, OID 1.3.101.110).
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI = Buffer.from("302a300506032b656e032100", "hex");

const Name = compile(NameSchema);
const RedemptionBody = compile(obj({ pub: str(), name: NameSchema }));
const AnswerBody = compile(obj({ link: str(), receiver: NameSchema, terms: TermsSchema }));

/** Supplies the requested number of fresh cryptographically random bytes on every call. */
type RandomBytes = (length: number) => Uint8Array;

/** The caller's vault record until it accepts an answer. The exact message is sent again after a restart. */
export interface RedemptionState {
	secret: string;
	privateKey: string;
	receiverKey: string;
	message: SealedRedemption;
}

/** An authenticated caller claim and the exact redemption to record against its offer. */
export interface Redemption {
	pub: Uint8Array;
	name: string;
	message: SealedRedemption;
}

/** The receiver's clock at redemption, the initial terms revision and the versions it now speaks. */
export interface RedemptionTerms {
	redeemedAt: number;
	revision: number;
	versions: number[];
}

function importKey(raw: Uint8Array, kind: "private" | "public"): KeyObject {
	if (raw.length !== KEY_BYTES) throw new RangeError("invalid X25519 key length");
	return kind === "private"
		? createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: "der", type: "pkcs8" })
		: createPublicKey({ key: Buffer.concat([SPKI, raw]), format: "der", type: "spki" });
}

function publicBytes(privateKey: KeyObject): Uint8Array {
	return new Uint8Array(createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(SPKI.length));
}

function sharedInput(privateKey: KeyObject, publicKey: Uint8Array, secret: Uint8Array): Buffer {
	let shared: Buffer;
	try {
		shared = diffieHellman({ privateKey, publicKey: importKey(publicKey, "public") });
	} catch {
		// OpenSSL can refuse low-order public keys in the exchange itself.
		throw new CoreError("not-ours");
	}
	if (equal(shared, ZERO_KEY)) throw new CoreError("not-ours");
	const input = Buffer.concat([shared, secret]);
	shared.fill(0);
	return input;
}

function deriveLinkKey(input: Uint8Array, offer: Uint8Array, caller: Uint8Array, receiver: Uint8Array): Uint8Array {
	const info = Buffer.concat([Buffer.from(`mearman.peers/${VERSION} link`), caller, receiver]);
	return new Uint8Array(hkdfSync("sha256", input, offer, info, KEY_BYTES));
}

function speaksVersion(versions: readonly number[]): boolean {
	return isHighestFirst(versions) && versions.includes(VERSION);
}

/** Makes an X25519 key pair as raw 32-byte keys. Put only the receiver's public half in the offer code. */
export function makePairingKey(random: RandomBytes): { privateKey: Uint8Array; publicKey: Uint8Array } {
	const privateKey = random(KEY_BYTES);
	return { privateKey, publicKey: publicBytes(importKey(privateKey, "private")) };
}

/** Prepares a redemption for `name` and its vault state. Throws `code-version` before drawing bytes when the offer names no supported version, or `bad-message` for an invalid name. */
export function beginRedemption(
	offer: Offer,
	random: RandomBytes,
	name: string,
): { state: RedemptionState; message: SealedRedemption } {
	const version = VERSIONS.find((candidate) => offer.versions.includes(candidate));
	if (version !== VERSION) throw new CoreError("code-version");
	if (!Name.check(name)) throw new CoreError("bad-message");
	const { privateKey, publicKey } = makePairingKey(random);
	const message = sealRedemption(offer.secret, offer.id, random(SALT_BYTES), { pub: toBase64url(publicKey), name });
	const state = {
		secret: toBase64url(offer.secret),
		privateKey: toBase64url(privateKey),
		receiverKey: toBase64url(offer.key),
		message,
	};
	return { state, message };
}

/** Checks the request and proof of the code before returning the caller's name, public key and exact message. Every refusal throws `CoreError("not-ours")`. */
export function readRedemption(offer: Pick<Offer, "id" | "secret">, message: unknown): Redemption {
	const opened = openRedemption(offer.secret, offer.id, message);
	if (!RedemptionBody.check(opened.value)) throw new CoreError("not-ours");
	try {
		return { pub: fromBase64url(opened.value.pub, KEY_BYTES), name: opened.value.name, message: opened.message };
	} catch {
		throw new CoreError("not-ours");
	}
}

/** Whether two canonical redemption messages are identical, so the receiver can send the first one's saved answer again. */
export function sameRedemption(a: SealedRedemption, b: SealedRedemption): boolean {
	return a.v === b.v && a.offer === b.offer && a.salt === b.salt && a.box === b.box;
}

/** Forms a link from an authenticated redemption and the offer's private key. The store commits the key and exact answer before sending. Refuses an unusable peer key with `not-ours` and malformed local terms with `bad-message`. */
export function answerRedemption(
	offer: Offer & { privateKey: Uint8Array },
	redemption: Redemption,
	random: RandomBytes,
	terms: RedemptionTerms,
): { linkKey: Uint8Array; link: Uint8Array; answer: SealedAnswer } {
	if (redemption.message.offer !== toBase64url(offer.id)) throw new CoreError("not-ours");
	const link = random(ID_BYTES);
	if (link.length !== ID_BYTES) throw new RangeError("invalid link length");
	const body = {
		link: toBase64url(link),
		receiver: offer.receiver,
		terms: {
			limits: offer.limits,
			expiresAt: terms.redeemedAt + offer.lifeDays * DAY_MS,
			revision: terms.revision,
			versions: terms.versions,
		},
	};
	if (!AnswerBody.check(body) || !speaksVersion(body.terms.versions)) throw new CoreError("bad-message");
	const requestSalt = fromBase64url(redemption.message.salt, SALT_BYTES);
	const input = sharedInput(importKey(offer.privateKey, "private"), redemption.pub, offer.secret);
	try {
		const linkKey = deriveLinkKey(input, offer.id, redemption.pub, offer.key);
		const answer = sealRedemptionAnswer(input, offer.id, requestSalt, random(SALT_BYTES), body);
		return { linkKey, link, answer };
	} finally {
		input.fill(0);
	}
}

/** Authenticates the answer to the recorded request and returns the new link and its terms. Every refused answer throws `CoreError("not-ours")`. */
export function finishRedemption(
	state: RedemptionState,
	answer: unknown,
): Terms & { linkKey: Uint8Array; link: Uint8Array; receiver: string; version: typeof VERSION } {
	const offer = fromBase64url(state.message.offer, ID_BYTES);
	const requestSalt = fromBase64url(state.message.salt, SALT_BYTES);
	const privateKey = importKey(fromBase64url(state.privateKey, KEY_BYTES), "private");
	const receiver = fromBase64url(state.receiverKey, KEY_BYTES);
	const input = sharedInput(privateKey, receiver, fromBase64url(state.secret, KEY_BYTES));
	try {
		const value = openRedemptionAnswer(input, offer, requestSalt, answer);
		if (!AnswerBody.check(value) || !speaksVersion(value.terms.versions)) throw new CoreError("not-ours");
		let link: Uint8Array;
		try {
			link = fromBase64url(value.link, ID_BYTES);
		} catch {
			throw new CoreError("not-ours");
		}
		const linkKey = deriveLinkKey(input, offer, publicBytes(privateKey), receiver);
		return { linkKey, link, receiver: value.receiver, ...value.terms, version: VERSION };
	} finally {
		input.fill(0);
	}
}
