import { createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import { fromBase64url, randomBytes, toBase64url } from "./bytes.ts";
import { CoreError } from "./error.ts";
import { VERSION } from "./wire.ts";

const KEY_BYTES = 32;
const LINK_BYTES = 16;
const OFFER_BYTES = 16;
const SALT_BYTES = 32;
const TAG_BYTES = 16;
const NONCE = Buffer.alloc(12);
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type Direction = "request" | "answer";

/** A version 1 answer on the wire, with canonical base64url fields. */
export interface SealedAnswer {
	v: typeof VERSION;
	salt: string;
	box: string;
}

/** A version 1 request on the wire, with a link id for routing. */
export interface SealedRequest extends SealedAnswer {
	link: string;
}

interface DecodedBox {
	salt: Uint8Array;
	box: Uint8Array;
}

/** The unauthenticated result of reading an incoming request envelope. */
export type Envelope =
	| ({ kind: "sealed"; link: Uint8Array } & DecodedBox)
	| ({ kind: "redemption"; offer: Uint8Array } & DecodedBox)
	| { kind: "other-version"; version: number }
	| { kind: "malformed" };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasFields(value: Record<string, unknown>, ...fields: string[]): boolean {
	return Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function readBox(json: Record<string, unknown>): DecodedBox | undefined {
	if (typeof json.salt !== "string" || typeof json.box !== "string") return undefined;
	try {
		const salt = fromBase64url(json.salt, SALT_BYTES);
		const box = fromBase64url(json.box);
		return box.length > TAG_BYTES ? { salt, box } : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Checks parsed request JSON and decodes its fields before authentication. A redemption's public key is inside its box.
 *
 * This reader handles one protocol version. Each later version needs its own envelope reader.
 */
export function readEnvelope(json: unknown): Envelope {
	if (!isRecord(json) || !Object.hasOwn(json, "v")) return { kind: "malformed" };
	const version = json.v;
	if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
		return { kind: "malformed" };
	}
	if (version !== VERSION) return { kind: "other-version", version };

	const field = Object.hasOwn(json, "link") ? "link" : "offer";
	const id = json[field];
	if (typeof id !== "string" || !hasFields(json, "v", field, "salt", "box")) return { kind: "malformed" };
	const sealed = readBox(json);
	if (sealed === undefined) return { kind: "malformed" };
	try {
		return field === "link"
			? { kind: "sealed", link: fromBase64url(id, LINK_BYTES), ...sealed }
			: { kind: "redemption", offer: fromBase64url(id, OFFER_BYTES), ...sealed };
	} catch {
		return { kind: "malformed" };
	}
}

function deriveKey(key: Uint8Array, salt: Uint8Array, direction: Direction): Uint8Array {
	return new Uint8Array(hkdfSync("sha256", key, salt, `mearman.peers/${VERSION} ${direction}`, KEY_BYTES));
}

function requestAad(link: Uint8Array): Buffer {
	return Buffer.concat([Buffer.from(`${VERSION}|request|`), link]);
}

function answerAad(link: Uint8Array, requestSalt: Uint8Array): Buffer {
	return Buffer.concat([Buffer.from(`${VERSION}|answer|`), link, Buffer.from("|"), requestSalt]);
}

function sealBox(
	key: Uint8Array,
	direction: Direction,
	aad: Uint8Array,
	value: unknown,
): { message: SealedAnswer; salt: Uint8Array } {
	const plaintext = JSON.stringify(value);
	const salt = randomBytes(SALT_BYTES);
	// The fresh salt gives this encryption its own key for the fixed nonce.
	const derived = deriveKey(key, salt, direction);
	try {
		const cipher = createCipheriv("aes-256-gcm", derived, NONCE, { authTagLength: TAG_BYTES });
		cipher.setAAD(aad);
		const box = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
		return { message: { v: VERSION, salt: toBase64url(salt), box: toBase64url(box) }, salt };
	} finally {
		derived.fill(0);
	}
}

function openBox(key: Uint8Array, direction: Direction, aad: Uint8Array, { salt, box }: DecodedBox): unknown {
	try {
		const derived = deriveKey(key, salt, direction);
		try {
			const decipher = createDecipheriv("aes-256-gcm", derived, NONCE, { authTagLength: TAG_BYTES });
			decipher.setAAD(aad);
			const tagStart = box.length - TAG_BYTES;
			decipher.setAuthTag(box.subarray(tagStart));
			// Do not interpret plaintext until final has authenticated it.
			const plaintext = Buffer.concat([decipher.update(box.subarray(0, tagStart)), decipher.final()]);
			const value: unknown = JSON.parse(UTF8.decode(plaintext));
			return value;
		} finally {
			derived.fill(0);
		}
	} catch {
		throw new CoreError("not-ours");
	}
}

/** Seals a JSON value with a 32-byte link key and 16-byte link id, returning the message and its fresh salt. Invalid lengths throw `RangeError`. */
export function sealRequest(
	key: Uint8Array,
	link: Uint8Array,
	value: unknown,
): { message: SealedRequest; salt: Uint8Array } {
	if (key.length !== KEY_BYTES || link.length !== LINK_BYTES) throw new RangeError("invalid key or link length");
	const { message, salt } = sealBox(key, "request", requestAad(link), value);
	return { message: { ...message, link: toBase64url(link) }, salt };
}

/** Opens request JSON with a 32-byte link key and returns its value and salt. Every refusal throws `CoreError("not-ours")`. */
export function openRequest(key: Uint8Array, message: unknown): { value: unknown; salt: Uint8Array } {
	const envelope = readEnvelope(message);
	if (key.length !== KEY_BYTES || envelope.kind !== "sealed") throw new CoreError("not-ours");
	return { value: openBox(key, "request", requestAad(envelope.link), envelope), salt: envelope.salt };
}

/** Seals a JSON value for a specific request, using its 16-byte link id and 32-byte salt with the 32-byte link key. Invalid lengths throw `RangeError`. */
export function sealAnswer(key: Uint8Array, link: Uint8Array, requestSalt: Uint8Array, value: unknown): SealedAnswer {
	if (key.length !== KEY_BYTES || link.length !== LINK_BYTES || requestSalt.length !== SALT_BYTES) {
		throw new RangeError("invalid key, link or request salt length");
	}
	return sealBox(key, "answer", answerAad(link, requestSalt), value).message;
}

/** Opens answer JSON for the given link and request salt. Every refusal throws `CoreError("not-ours")`. */
export function openAnswer(key: Uint8Array, link: Uint8Array, requestSalt: Uint8Array, message: unknown): unknown {
	if (
		key.length !== KEY_BYTES ||
		link.length !== LINK_BYTES ||
		requestSalt.length !== SALT_BYTES ||
		!isRecord(message) ||
		message.v !== VERSION ||
		!hasFields(message, "v", "salt", "box")
	) {
		throw new CoreError("not-ours");
	}
	const box = readBox(message);
	if (box === undefined) throw new CoreError("not-ours");
	return openBox(key, "answer", answerAad(link, requestSalt), box);
}
