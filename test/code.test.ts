// `src/core/code.ts`: the offer code, and the limits it carries.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAddress } from "../src/core/address.ts";
import { randomBytes, toBase64url } from "../src/core/bytes.ts";
import { decodeCode, encodeCode, type Offer } from "../src/core/code.ts";
import { CoreError, type CoreErrorCode } from "../src/core/error.ts";
import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS, MAX_LIFE_DAYS } from "../src/core/limits.ts";

const coded = (code: CoreErrorCode) => (error: unknown) => error instanceof CoreError && error.code === code;

const offer: Offer = {
	id: randomBytes(16),
	secret: randomBytes(32),
	key: randomBytes(32),
	addresses: [parseAddress("https://pi.example"), parseAddress("http://127.0.0.1:8080")],
	receiver: "Workstation",
	limits: DEFAULT_LIMITS,
	lifeDays: DEFAULT_LIFE_DAYS,
	versions: [1],
	codeExpiresAt: 1_800_000_000_000,
};

/** The object `offer`'s code holds. */
const payload = {
	i: toBase64url(offer.id),
	s: toBase64url(offer.secret),
	k: toBase64url(offer.key),
	a: ["https://pi.example", "http://127.0.0.1:8080"],
	n: "Workstation",
	l: { followUps: true, tasksAtOnce: 3, onward: false },
	d: 30,
	v: [1],
	c: 1_800_000_000_000,
};

const codeOf = (bytes: string | Uint8Array) => `pirp1.${toBase64url(Buffer.from(bytes))}`;
const codeWith = (changed: Record<string, unknown>) => codeOf(JSON.stringify({ ...payload, ...changed }));

describe("limits", () => {
	it("defaults to follow-ups, three tasks at once, nothing onward, for 30 of at most 365 days", () => {
		assert.deepEqual(DEFAULT_LIMITS, { followUps: true, tasksAtOnce: 3, onward: false });
		assert.equal(DEFAULT_LIFE_DAYS, 30);
		assert.equal(MAX_LIFE_DAYS, 365);
	});
});

/** What reorders or breaks a line of text, or is no character: refused in a name another server states (V3). */
const DISRUPTIVE = [
	...[0x00, 0x0a, 0x7f, 0x9b, 0x061c, 0x200e, 0x200f, 0x2028, 0x2029],
	...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069],
	// Halves of a surrogate pair on their own, which JSON can write only as escapes.
	...[0xd800, 0xdfff],
];

const hex = (point: number) => `U+${point.toString(16).toUpperCase().padStart(4, "0")}`;

describe("V3: a name in a code is one line of text that reads as written", () => {
	for (const point of DISRUPTIVE) {
		it(`V3 refuses a name with ${hex(point)}`, () => {
			const code = codeWith({ n: `a${String.fromCodePoint(point)}b` });
			assert.throws(() => decodeCode(code), coded("bad-code"));
		});
	}
	it("V3 refuses a lone surrogate written as a JSON escape", () => {
		const json = JSON.stringify(payload).replace('"Workstation"', '"a\\ud800b"');
		assert.ok(json.includes("\\ud800"));
		assert.throws(() => decodeCode(codeOf(json)), coded("bad-code"));
	});
	it("V3 keeps the joiners of emoji and scripts", () => {
		for (const name of ["\u{1f469}\u200d\u{1f4bb}", "\u0645\u06cc\u200c\u062e", "\u05de\u05d7\u05e9\u05d1"]) {
			assert.equal(decodeCode(codeWith({ n: name })).receiver, name);
		}
	});
});

describe("F2: the offer code", () => {
	it("is pirp1. and base64url of the offer under short keys", () => {
		assert.equal(encodeCode(offer), codeOf(JSON.stringify(payload)));
	});
	it("F2 carries a secret of 256 random bits and the moment it stops working", () => {
		const decoded = decodeCode(encodeCode(offer));
		assert.equal(decoded.secret.length, 32);
		assert.equal(decoded.codeExpiresAt, offer.codeExpiresAt);
		for (const length of [15, 31, 33]) {
			assert.throws(() => decodeCode(codeWith({ s: toBase64url(randomBytes(length)) })), coded("bad-code"));
		}
	});
	it("reads back what it wrote", () => {
		assert.deepEqual(decodeCode(encodeCode(offer)), offer);
	});
	it("reads a code whose time has passed, which only the receiver's clock judges", () => {
		assert.equal(decodeCode(codeWith({ c: 0 })).codeExpiresAt, 0);
	});
	it("trims surrounding white space", () => {
		assert.deepEqual(decodeCode(` \n\t${encodeCode(offer)} \r\n`), offer);
	});
	it("takes each field at its bounds", () => {
		for (const changed of [
			{ a: ["https://a.example"] },
			{ a: Array.from({ length: 8 }, (_, at) => `https://a${at}.example`) },
			{ n: "n" },
			{ n: "n".repeat(80) },
			{ n: "\u{1f600}".repeat(80) },
			{ l: { followUps: false, tasksAtOnce: 1, onward: true } },
			{ l: { followUps: true, tasksAtOnce: 20, onward: false } },
			{ d: 1 },
			{ d: 365 },
			{ v: [2, 1] },
			{ v: Array.from({ length: 20 }, (_, at) => 20 - at) },
		]) {
			assert.doesNotThrow(() => decodeCode(codeWith(changed)), JSON.stringify(changed));
		}
	});

	const REFUSED: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
		["a short id", { i: toBase64url(randomBytes(15)) }],
		["a long id", { i: toBase64url(randomBytes(17)) }],
		["a padded id", { i: `${toBase64url(randomBytes(16))}==` }],
		["an id that is no text", { i: 1 }],
		["a secret that is no text", { s: null }],
		["no receiver public key", { k: undefined }],
		["a short receiver public key", { k: toBase64url(randomBytes(31)) }],
		["a long receiver public key", { k: toBase64url(randomBytes(33)) }],
		["a padded receiver public key", { k: `${payload.k}=` }],
		["a receiver public key that is no text", { k: 1 }],
		["no address", { a: [] }],
		["nine addresses", { a: Array.from({ length: 9 }, (_, at) => `https://a${at}.example`) }],
		["a refused address", { a: ["https://pi.example", "http://pi.example"] }],
		["an address that is no text", { a: [{ origin: "https://pi.example" }] }],
		["an empty name", { n: "" }],
		["a name of 81 characters", { n: "n".repeat(81) }],
		["no task at once", { l: { followUps: true, tasksAtOnce: 0, onward: false } }],
		["21 tasks at once", { l: { followUps: true, tasksAtOnce: 21, onward: false } }],
		["half a task", { l: { followUps: true, tasksAtOnce: 1.5, onward: false } }],
		["a limit missing", { l: { followUps: true, tasksAtOnce: 3 } }],
		["an unknown limit", { l: { followUps: true, tasksAtOnce: 3, onward: false, more: true } }],
		["a life of no days", { d: 0 }],
		["a life of 366 days", { d: 366 }],
		["a life of part of a day", { d: 1.5 }],
		["no version", { v: [] }],
		["21 versions", { v: Array.from({ length: 21 }, (_, at) => 21 - at) }],
		["versions lowest first", { v: [1, 2] }],
		["a version twice", { v: [1, 1] }],
		["version 0", { v: [0] }],
		["part of a version", { v: [1.5] }],
		["a version past exact numbers", { v: [2 ** 53] }],
		["a time before 1970", { c: -1 }],
		["part of a millisecond", { c: 1.5 }],
		["a time past exact numbers", { c: 2 ** 53 }],
		["a time that is text", { c: "1800000000000" }],
		["a missing field", { n: undefined }],
		["an unknown field", { x: 1 }],
	];
	for (const [what, changed] of REFUSED) {
		it(`refuses ${what}`, () => {
			assert.throws(() => decodeCode(codeWith(changed)), coded("bad-code"));
		});
	}

	for (const [what, text] of [
		["nothing", ""],
		["another text", "hello"],
		["the prefix alone", "pirp1."],
		["no number", "pirp.AAAA"],
		["a body that is not base64url", "pirp1.!!!!"],
		["a padded body", `${codeOf(JSON.stringify(payload))}=`],
		["white space inside", `pirp1. ${toBase64url(Buffer.from(JSON.stringify(payload)))}`],
		["a body that is not JSON", codeOf("{")],
		["a name that is not UTF-8", codeOf(Buffer.from(JSON.stringify({ ...payload, n: "\u00ff" }), "latin1"))],
		["a byte order mark", codeOf(`\ufeff${JSON.stringify(payload)}`)],
		["a body that is a list", codeOf("[]")],
		["a body that is null", codeOf("null")],
		["a __proto__ field", codeOf(`{"__proto__":{},${JSON.stringify(payload).slice(1)}`)],
		["an endless number", codeOf(JSON.stringify(payload).replace("1800000000000", "1e400"))],
	] as const) {
		it(`refuses ${what}`, () => {
			assert.throws(() => decodeCode(text), coded("bad-code"));
		});
	}

	it("refuses more than 4,000 characters", () => {
		const padded = (spaces: number) => codeOf(JSON.stringify(payload) + " ".repeat(spaces));
		let spaces = 0;
		while (padded(spaces + 1).length <= 4000) spaces++;
		assert.doesNotThrow(() => decodeCode(padded(spaces)));
		assert.throws(() => decodeCode(padded(spaces + 1)), coded("bad-code"));
	});
	it("tells a code of another version apart", () => {
		for (const text of ["pirp2.AAAA", "pirp10.AAAA", "pirp0.", " pirp2.anything at all "]) {
			assert.throws(() => decodeCode(text), coded("code-version"), text);
		}
	});
	it("keeps the code out of its message", () => {
		const text = encodeCode(offer);
		assert.throws(
			() => decodeCode(`${text}!`),
			(error: unknown) =>
				error instanceof CoreError && !error.message.includes(payload.s) && error.cause === undefined,
		);
	});

	it("writes no code it would not read", () => {
		for (const wrong of [
			{ id: randomBytes(15) },
			{ secret: randomBytes(16) },
			{ key: randomBytes(31) },
			{ addresses: [] },
			{ receiver: "" },
			{ lifeDays: 366 },
			{ versions: [1, 2] },
		]) {
			assert.throws(() => encodeCode({ ...offer, ...wrong }), coded("bad-code"), Object.keys(wrong)[0]);
		}
	});
	it("refuses to write an offer too long for a code", () => {
		const long = Array.from({ length: 8 }, (_, at) => parseAddress(`https://${at}${"a".repeat(291)}`));
		const versions = Array.from({ length: 20 }, (_, at) => Number.MAX_SAFE_INTEGER - at);
		const receiver = "\u{1f600}".repeat(80);
		assert.throws(() => encodeCode({ ...offer, addresses: long, versions, receiver }), coded("bad-code"));
	});
});
