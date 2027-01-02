// `src/core/wire.ts`: the requests, answers and reports of the protocol.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CoreError } from "../src/core/error.ts";
import {
	ANSWER_MAX_BYTES,
	LINK_MAX_INPUTS,
	MESSAGE_MAX_BYTES,
	PAGE_MAX_BYTES,
	REASON_MAX_LENGTH,
	TEXT_MAX_BYTES,
	WAIT_MAX_MS,
} from "../src/core/limits.ts";
import {
	cutText,
	isForNow,
	isRecorded,
	type RefusalCode,
	type Report,
	type Request,
	readAnswer,
	readRequest,
	readUnsupportedVersion,
	sizeOf,
	UNSUPPORTED_VERSION,
	VERSION,
	VERSIONS,
} from "../src/core/wire.ts";

const refused = (error: unknown) => error instanceof CoreError && error.code === "bad-message";

const TASK = "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d44";
const INPUT = "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d45";
const REPORT = "0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d46";

const REQUESTS: ReadonlyArray<Request> = [
	{ op: "confirm" },
	{ op: "start", task: TASK, crossed: 1, asker: "Ada", text: "do it" },
	{ op: "start", task: TASK, crossed: 1, asker: "Ada", name: "Tidy up", text: "do it" },
	{ op: "input", task: TASK, input: INPUT, text: "and this" },
	{ op: "stop", task: TASK },
	{ op: "reports", wait: 0 },
	{ op: "reports", after: { number: 1, id: REPORT }, wait: WAIT_MAX_MS },
	{ op: "close" },
];

const terms = {
	limits: { followUps: true, tasksAtOnce: 3, onward: false },
	expiresAt: 1_800_000_000_000,
	revision: 0,
	versions: [1],
};

const head = { number: 1, id: REPORT, task: TASK, at: 1_800_000_000_000 };
const ends = { cutShort: [INPUT], dropped: [TASK], handedOn: 0 };
const REPORTS: ReadonlyArray<Report> = [
	{ ...head, kind: "accepted" },
	{ ...head, kind: "ended", input: INPUT, answer: "done", cut: false },
	{ ...head, kind: "ended", input: INPUT, silent: true },
	{ ...head, kind: "failed", reason: "no-session", ...ends },
	{ ...head, kind: "stopped", by: "caller", ...ends },
	{ ...head, kind: "handed-on-settled", left: 0 },
];

/** Every answer of each request, refusals aside. */
const ANSWERS = [
	["confirm", { ok: true, terms }],
	["start", { ok: true, recorded: true, terms }],
	["input", { ok: true, recorded: true, terms }],
	["stop", { ok: true, recorded: true, terms }],
	["stop", { ok: true, outcome: "refused", reason: "expired", terms }],
	["stop", { ok: true, outcome: "stopped", terms }],
	["reports", { ok: true, reports: REPORTS, terms }],
	["reports", { ok: true, reports: [], terms }],
	["close", { ok: true, closed: true, terms }],
] as const;

it("T3 T7 no_room is permanent and can be returned as a recorded stop outcome", () => {
	assert.deepEqual(readAnswer("start", { ok: false, forNow: false, code: "no_room", text: "No room", terms }), {
		ok: false,
		forNow: false,
		code: "no_room",
		text: "No room",
		terms,
	});
	assert.deepEqual(readAnswer("stop", { ok: true, outcome: "refused", reason: "no_room", terms }), {
		ok: true,
		outcome: "refused",
		reason: "no_room",
		terms,
	});
});

const OPS = ["confirm", "start", "input", "stop", "reports", "close"] as const;

const start = { op: "start", task: TASK, crossed: 1, asker: "Ada", text: "do it" };
const reportsAnswer = (...reports: unknown[]) => ({ ok: true, reports, terms });
const ended = { ...head, kind: "ended", input: INPUT, answer: "done", cut: false };
const failed = { ...head, kind: "failed", reason: "error", ...ends };

/** A character of each size in JSON, with that size: the last three are the worst. */
const CHARACTERS = [
	["a letter", "a", 1],
	["two bytes", "\u00e9", 2],
	["three bytes", "\u20ac", 3],
	["four bytes", "\u{1f600}", 4],
	["a quote", '"', 2],
	["a line break", "\n", 2],
	["a control character", "\u0001", 6],
	["a lone surrogate", "\ud800", 6],
] as const;

/** As many of `character` as a text of at most `max` bytes holds, and letters for what is left, so that it is exactly `max`. */
function filled(character: string, max: number): string {
	const each = sizeOf(character) - sizeOf("");
	const room = max - sizeOf("");
	return "a".repeat(room % each) + character.repeat(Math.floor(room / each));
}

const ids = (count: number) =>
	Array.from({ length: count }, (_, at) => `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`);

describe("requests", () => {
	it("R2 carries the restore reason on a close", () => {
		const close = { op: "close", reason: "gone_back" };
		assert.deepEqual(readRequest(JSON.parse(JSON.stringify(close))), close);
		assert.deepEqual(readRequest({ op: "close" }), { op: "close" });
		assert.throws(() => readRequest({ op: "close", reason: "revoked" }), refused);
	});
	it("reads every request as it was written", () => {
		for (const request of REQUESTS) {
			assert.deepEqual(readRequest(JSON.parse(JSON.stringify(request))), request);
		}
	});
	it("refuses an unknown field on every request", () => {
		for (const request of REQUESTS) {
			assert.throws(() => readRequest({ ...request, more: 1 }), refused, request.op);
		}
	});
	it("refuses each request with a field missing", () => {
		for (const request of REQUESTS) {
			for (const key of Object.keys(request).filter((key) => key !== "after" && key !== "name")) {
				const without = Object.fromEntries(Object.entries(request).filter(([name]) => name !== key));
				assert.throws(() => readRequest(without), refused, `${request.op} without ${key}`);
			}
		}
	});
	it("refuses an unknown op and what is no request", () => {
		for (const value of [{ op: "revoke" }, { op: "" }, {}, null, [], "close", 1, undefined]) {
			assert.throws(() => readRequest(value), refused, JSON.stringify(value));
		}
	});
	it("refuses an unknown field beside the last report", () => {
		assert.throws(() => readRequest({ op: "reports", after: { number: 1, id: REPORT, more: 1 }, wait: 0 }), refused);
	});
	it("Q4 names every task and input by a lower case UUID", () => {
		for (const id of ["", "1", TASK.toUpperCase(), `${TASK}a`, TASK.slice(1), 1]) {
			assert.throws(() => readRequest({ ...start, task: id }), refused, `task ${id}`);
			assert.throws(() => readRequest({ op: "input", task: TASK, input: id, text: "x" }), refused, `input ${id}`);
			assert.throws(() => readRequest({ op: "stop", task: id }), refused, `stop ${id}`);
		}
	});
	it("takes any count of links crossed from 1, so that too many can be answered", () => {
		for (const crossed of [1, 3, 4, Number.MAX_SAFE_INTEGER]) {
			assert.doesNotThrow(() => readRequest({ ...start, crossed }));
		}
		for (const crossed of [0, -1, 1.5, 2 ** 53]) {
			assert.throws(() => readRequest({ ...start, crossed }), refused, String(crossed));
		}
	});
	it("Q7 bounds a name at 80 characters", () => {
		for (const [request, key] of [
			[start, "asker"],
			[start, "name"],
		] as const) {
			for (const length of [1, 79, 80]) {
				assert.doesNotThrow(() => readRequest({ ...request, [key]: "\u{1f600}".repeat(length) }));
			}
			for (const value of ["", "n".repeat(81), "a\nb"]) {
				assert.throws(() => readRequest({ ...request, [key]: value }), refused, key);
			}
		}
	});
	it("Q7 bounds a text at 131,072 bytes of JSON, not characters", () => {
		assert.equal(TEXT_MAX_BYTES, 131_072);
		for (const request of [start, { op: "input", task: TASK, input: INPUT }]) {
			for (const [what, character] of CHARACTERS) {
				const longest = filled(character, TEXT_MAX_BYTES);
				for (const text of [longest, longest.slice(0, -character.length)]) {
					assert.doesNotThrow(() => readRequest({ ...request, text }), what);
				}
				assert.throws(() => readRequest({ ...request, text: `${longest}${character}` }), refused, what);
			}
			assert.throws(() => readRequest({ ...request, text: "" }), refused);
		}
	});
	it("Q7 asks for reports after a number and id together, waiting at most 25 seconds", () => {
		assert.equal(WAIT_MAX_MS, 25_000);
		for (const wait of [0, 1, WAIT_MAX_MS - 1, WAIT_MAX_MS]) {
			assert.doesNotThrow(() => readRequest({ op: "reports", wait }));
		}
		for (const wait of [-1, WAIT_MAX_MS + 1, 0.5]) {
			assert.throws(() => readRequest({ op: "reports", wait }), refused, String(wait));
		}
		for (const after of [
			{ number: 1 },
			{ id: REPORT },
			{ number: 0, id: REPORT },
			{ number: 1.5, id: REPORT },
			null,
		]) {
			assert.throws(() => readRequest({ op: "reports", after, wait: 0 }), refused, JSON.stringify(after));
		}
	});
});

describe("refusals", () => {
	const TABLE: Record<RefusalCode, { forNow: boolean; recorded: boolean }> = {
		busy: { forNow: true, recorded: false },
		unavailable: { forNow: true, recorded: false },
		waiting: { forNow: true, recorded: false },
		expired: { forNow: false, recorded: true },
		not_allowed: { forNow: false, recorded: true },
		ended: { forNow: false, recorded: true },
		too_many_links: { forNow: false, recorded: true },
		no_room: { forNow: false, recorded: true },
		invalid: { forNow: false, recorded: true },
		full: { forNow: false, recorded: false },
		conflict: { forNow: false, recorded: false },
		unknown_task: { forNow: false, recorded: false },
		revoked: { forNow: false, recorded: false },
		gone_back: { forNow: false, recorded: false },
	};
	// `Object.keys` answers `string[]`; the keys of this table are exactly `RefusalCode`, as its type says.
	const codes = Object.keys(TABLE) as RefusalCode[];
	const refusal = (code: string, forNow: boolean) => ({ ok: false, code, text: "no", forNow, terms });

	it("says for each code whether it is for now and whether it is recorded", () => {
		for (const code of codes) {
			assert.deepEqual({ forNow: isForNow(code), recorded: isRecorded(code) }, TABLE[code], code);
		}
	});
	it("Q4 refuses a second content under an id for good, and records nothing", () => {
		assert.equal(isForNow("conflict"), false);
		assert.equal(isRecorded("conflict"), false);
	});
	it("answers every request with every refusal", () => {
		for (const op of OPS) {
			for (const code of codes) {
				const answer = refusal(code, isForNow(code));
				assert.deepEqual(readAnswer(op, answer), answer, `${op} ${code}`);
			}
		}
	});
	it("refuses a code that says other than the table whether it is for now", () => {
		for (const code of codes) {
			assert.throws(() => readAnswer("start", refusal(code, !isForNow(code))), refused, code);
		}
	});
	it("refuses an unknown field on a refusal", () => {
		assert.throws(() => readAnswer("start", { ...refusal("busy", true), more: 1 }), refused);
		assert.throws(() => readAnswer("start", { ...refusal("full", false), more: 1 }), refused);
	});
	it("refuses an unknown code", () => {
		for (const forNow of [true, false]) {
			assert.throws(() => readAnswer("start", refusal("gone", forNow)), refused);
			assert.throws(() => readAnswer("start", refusal("toString", forNow)), refused);
		}
	});
	it("Q7 bounds the words of a refusal at 200 characters", () => {
		assert.equal(REASON_MAX_LENGTH, 200);
		for (const length of [0, 199, 200]) {
			assert.doesNotThrow(() => readAnswer("start", { ...refusal("busy", true), text: "\u{1f600}".repeat(length) }));
		}
		assert.throws(() => readAnswer("start", { ...refusal("busy", true), text: "x".repeat(201) }), refused);
	});
	it("refuses words that reorder or break a line, as in a name", () => {
		for (const character of ["\n", "\u0000", "\u202e", "\u2028", "\u2066", "\ud800"]) {
			const text = `a${character}b`;
			assert.throws(() => readAnswer("start", { ...refusal("busy", true), text }), refused, JSON.stringify(text));
		}
		assert.doesNotThrow(() => readAnswer("start", { ...refusal("busy", true), text: "\u{1f469}\u200d\u{1f4bb}" }));
	});
	it("R2 says in one way that a link ended because a side went back", () => {
		assert.throws(() => readAnswer("reports", { ok: true, outcome: "gone-back", terms }), refused);
		for (const op of OPS) assert.doesNotThrow(() => readAnswer(op, refusal("gone_back", false)));
	});
});

describe("answers", () => {
	it("reads every answer as it was written", () => {
		for (const [op, answer] of ANSWERS) {
			assert.deepEqual(readAnswer(op, JSON.parse(JSON.stringify(answer))), answer);
		}
	});
	it("refuses an unknown field, and an answer without terms", () => {
		for (const [op, answer] of ANSWERS) {
			assert.throws(() => readAnswer(op, { ...answer, more: 1 }), refused, op);
			const { terms: _, ...bare } = answer;
			assert.throws(() => readAnswer(op, bare), refused, op);
		}
		assert.throws(() => readAnswer("start", { ok: false, code: "busy", text: "no", forNow: true }), refused);
	});
	it("refuses another request's answer", () => {
		assert.throws(() => readAnswer("start", { ok: true, closed: true, terms }), refused);
		assert.throws(() => readAnswer("close", { ok: true, recorded: true, terms }), refused);
		assert.throws(() => readAnswer("confirm", { ok: true, closed: true, terms }), refused);
	});
	it("answers a stop with a refusal only if that refusal was recorded", () => {
		const outcome = (reason: string) => ({ ok: true, outcome: "refused", reason, terms });
		for (const reason of ["expired", "not_allowed", "ended", "too_many_links", "no_room", "invalid"]) {
			assert.doesNotThrow(() => readAnswer("stop", outcome(reason)));
		}
		for (const reason of ["busy", "waiting", "full", "conflict", "unknown_task", "revoked", "gone_back", "other"]) {
			assert.throws(() => readAnswer("stop", outcome(reason)), refused, reason);
		}
	});
	it("F6 confirmation carries no name in either direction", () => {
		assert.deepEqual(readRequest({ op: "confirm" }), { op: "confirm" });
		assert.deepEqual(readAnswer("confirm", { ok: true, terms }), { ok: true, terms });
		assert.throws(() => readRequest({ op: "confirm", name: "Caller" }), refused);
		assert.throws(() => readAnswer("confirm", { ok: true, name: "Receiver", terms }), refused);
	});
	it("Q7 bounds each term", () => {
		const taken = (changed: object) =>
			readAnswer("start", { ok: true, recorded: true, terms: { ...terms, ...changed } });
		for (const changed of [
			{ expiresAt: 0 },
			{ expiresAt: Number.MAX_SAFE_INTEGER },
			{ revision: 0 },
			{ revision: Number.MAX_SAFE_INTEGER },
		]) {
			assert.doesNotThrow(() => taken(changed));
		}
		for (const changed of [
			{ expiresAt: -1 },
			{ expiresAt: 2 ** 53 },
			{ revision: -1 },
			{ revision: 2 ** 53 },
			{ revision: 0.5 },
			{ limits: { ...terms.limits, tasksAtOnce: 21 } },
			{ limits: { ...terms.limits, more: true } },
			{ more: 1 },
		]) {
			assert.throws(() => taken(changed), refused, JSON.stringify(changed));
		}
	});
});

/** Each is no id: not a UUID, or not in lower case. */
const NO_IDS = ["", "1", TASK.toUpperCase(), `${TASK}a`, TASK.slice(1), 1];

describe("reports", () => {
	it("Q4 names the report, its task and its inputs by lower case UUIDs", () => {
		for (const id of NO_IDS) {
			for (const report of [
				{ ...failed, id },
				{ ...failed, task: id },
				{ ...ended, input: id },
				{ ...failed, cutShort: [id] },
				{ ...failed, dropped: [id] },
			]) {
				assert.throws(() => readAnswer("reports", reportsAnswer(report)), refused, JSON.stringify(report));
			}
			assert.throws(() => readRequest({ op: "reports", after: { number: 1, id }, wait: 0 }), refused, String(id));
		}
	});
	it("refuses an unknown kind, reason and side", () => {
		for (const report of [
			{ ...head, kind: "handed-on-ended" },
			{ ...failed, reason: "disk full" },
			{ ...head, kind: "stopped", by: "somebody", ...ends },
		]) {
			assert.throws(() => readAnswer("reports", reportsAnswer(report)), refused, JSON.stringify(report));
		}
		for (const reason of ["no-session", "no-model", "error", "unclear"]) {
			assert.doesNotThrow(() => readAnswer("reports", reportsAnswer({ ...failed, reason })));
		}
		for (const by of ["caller", "receiver"]) {
			assert.doesNotThrow(() => readAnswer("reports", reportsAnswer({ ...head, kind: "stopped", by, ...ends })));
		}
	});
	it("refuses an unknown field on every kind, and a task's end with no word on what it leaves", () => {
		for (const report of REPORTS) {
			assert.throws(() => readAnswer("reports", reportsAnswer({ ...report, more: 1 })), refused, report.kind);
		}
		for (const key of ["cutShort", "dropped", "handedOn"]) {
			const without = Object.fromEntries(Object.entries(failed).filter(([name]) => name !== key));
			assert.throws(() => readAnswer("reports", reportsAnswer(without)), refused, key);
		}
	});
	it("names a task's first input by the task's id", () => {
		for (const report of [
			{ ...ended, input: TASK },
			{ ...failed, cutShort: [TASK] },
		]) {
			assert.deepEqual(readAnswer("reports", reportsAnswer(report)), reportsAnswer(report));
		}
	});
	it("ends an input with an answer or with silence, never both", () => {
		for (const report of [
			{ ...ended, silent: true },
			{ ...head, kind: "ended", input: INPUT },
			{ ...ended, cut: 1 },
		]) {
			assert.throws(() => readAnswer("reports", reportsAnswer(report)), refused, JSON.stringify(report));
		}
	});
	it("Q7 bounds each number of a report", () => {
		for (const report of [
			{ ...failed, number: 0 },
			{ ...failed, at: -1 },
			{ ...failed, handedOn: -1 },
			{ ...failed, handedOn: 0.5 },
			{ ...head, kind: "handed-on-settled", left: -1 },
		]) {
			assert.throws(() => readAnswer("reports", reportsAnswer(report)), refused, JSON.stringify(report));
		}
		// Every number of a report and of the request for more stops at the largest exact one.
		const bounded = (value: number) => [
			() => readAnswer("reports", reportsAnswer({ ...failed, number: value })),
			() => readAnswer("reports", reportsAnswer({ ...failed, at: value })),
			() => readAnswer("reports", reportsAnswer({ ...failed, handedOn: value })),
			() => readAnswer("reports", reportsAnswer({ ...head, kind: "handed-on-settled", left: value })),
			() => readRequest({ op: "reports", after: { number: value, id: REPORT }, wait: 0 }),
		];
		for (const read of bounded(Number.MAX_SAFE_INTEGER)) assert.doesNotThrow(read);
		for (const read of bounded(2 ** 53)) assert.throws(read, refused);
	});
	it("Q7 names one input cut short, and no more dropped than a link holds", () => {
		assert.equal(LINK_MAX_INPUTS, 10_000);
		const many = (cutShort: string[], dropped: string[]) =>
			readAnswer("reports", reportsAnswer({ ...failed, cutShort, dropped }));
		assert.doesNotThrow(() => many([], []));
		assert.doesNotThrow(() => many(ids(1), ids(LINK_MAX_INPUTS - 1)));
		assert.doesNotThrow(() => many([], ids(LINK_MAX_INPUTS)));
		assert.throws(() => many(ids(2), []), refused);
		assert.throws(() => many([], ids(LINK_MAX_INPUTS + 1)), refused);
	});
	it("T17 bounds an answer at 262,144 bytes of JSON, not characters", () => {
		assert.equal(ANSWER_MAX_BYTES, 262_144);
		const taken = (answer: string) => readAnswer("reports", reportsAnswer({ ...ended, answer, cut: true }));
		assert.doesNotThrow(() => taken(""));
		for (const [what, character] of CHARACTERS) {
			const longest = filled(character, ANSWER_MAX_BYTES);
			assert.doesNotThrow(() => taken(longest), what);
			assert.doesNotThrow(() => taken(longest.slice(0, -character.length)), what);
			assert.throws(() => taken(`${longest}${character}`), refused, what);
		}
	});
	it("Q7 bounds a page at 524,288 bytes", () => {
		assert.equal(PAGE_MAX_BYTES, 524_288);
		const first = { ...ended, answer: filled("a", ANSWER_MAX_BYTES) };
		const bytes = (second: string) => Buffer.byteLength(JSON.stringify([first, { ...ended, answer: second }]));
		const fill = PAGE_MAX_BYTES - bytes("");
		const page = (length: number) =>
			readAnswer("reports", reportsAnswer(first, { ...ended, answer: "a".repeat(length) }));
		assert.equal(bytes("a".repeat(fill)), PAGE_MAX_BYTES);
		assert.doesNotThrow(() => page(fill - 1));
		assert.doesNotThrow(() => page(fill));
		assert.throws(() => page(fill + 1), refused);
	});
	it("Q7 always has room in a page for any one report", () => {
		const most = Number.MAX_SAFE_INTEGER;
		const largest = { ...head, number: most, at: most };
		const dropped = ids(LINK_MAX_INPUTS);
		for (const report of [
			...CHARACTERS.map(([, character]) => ({
				...largest,
				kind: "ended" as const,
				input: INPUT,
				answer: filled(character, ANSWER_MAX_BYTES),
				cut: false,
			})),
			{
				...largest,
				kind: "failed" as const,
				reason: "no-session" as const,
				cutShort: [INPUT],
				dropped,
				handedOn: most,
			},
			{ ...largest, kind: "stopped" as const, by: "receiver" as const, cutShort: [INPUT], dropped, handedOn: most },
		]) {
			assert.doesNotThrow(() => readAnswer("reports", reportsAnswer(report)), report.kind);
		}
	});
	it("Q7 fits the largest messages into 1,048,576 bytes once sealed", () => {
		assert.equal(MESSAGE_MAX_BYTES, 1_048_576);
		const base64url = (bytes: number) => Math.ceil((bytes * 4) / 3);
		// The envelope of section 4.2 of the plan around a box that holds the plaintext and a tag of 16 bytes.
		const sealed = (message: unknown, envelope: object) =>
			Buffer.byteLength(JSON.stringify({ ...envelope, box: "" })) +
			base64url(Buffer.byteLength(JSON.stringify(message)) + 16);
		const salt = "s".repeat(base64url(32));
		const request = { v: VERSION, link: "l".repeat(base64url(16)), salt };
		const answer = { v: VERSION, salt };
		const most = Number.MAX_SAFE_INTEGER;
		const longestTerms = {
			limits: { followUps: false, tasksAtOnce: 20, onward: false },
			expiresAt: most,
			revision: most,
			versions: Array.from({ length: 20 }, (_, at) => most - at),
		};
		const name = "\u{1f600}".repeat(80);
		for (const [what, character] of CHARACTERS) {
			const text = filled(character, TEXT_MAX_BYTES);
			const longest = { ...start, crossed: most, asker: name, name, text };
			assert.ok(sealed(readRequest(longest), request) <= MESSAGE_MAX_BYTES, what);
			const half = { ...ended, answer: filled(character, ANSWER_MAX_BYTES) };
			// A page filled to its limit: one longest answer and another as long as still fits.
			const room = PAGE_MAX_BYTES - Buffer.byteLength(JSON.stringify([half, { ...ended, answer: "" }])) + sizeOf("");
			const page = { ok: true, reports: [half, { ...ended, answer: filled(character, room) }], terms: longestTerms };
			assert.ok(Buffer.byteLength(JSON.stringify(page.reports)) > PAGE_MAX_BYTES - sizeOf(character), what);
			assert.ok(sealed(readAnswer("reports", page), answer) <= MESSAGE_MAX_BYTES, what);
		}
	});
});

describe("T17: cutText", () => {
	it("Q7 measures a text by the bytes of its JSON", () => {
		assert.equal(sizeOf(""), 2);
		for (const [what, character, size] of CHARACTERS) {
			assert.equal(sizeOf(character), size + 2, what);
		}
	});
	it("T17 leaves a text within the limit as it is", () => {
		for (const [text, max] of [
			["", 2],
			["abc", 5],
			["abc", 6],
			["\u{1f600}", 6],
			['"', 4],
		] as const) {
			assert.deepEqual(cutText(text, max), { text, cut: false });
		}
	});
	it("T17 cuts at the limit and says so", () => {
		assert.deepEqual(cutText("abcd", 5), { text: "abc", cut: true });
		assert.deepEqual(cutText("abc", 2), { text: "", cut: true });
		assert.deepEqual(cutText('a"b', 4), { text: "a", cut: true });
		assert.deepEqual(cutText("a\u0001b", 8), { text: "a", cut: true });
		assert.deepEqual(cutText("a\u0001b", 9), { text: "a\u0001", cut: true });
	});
	it("T17 never splits a four byte character on the edge", () => {
		for (const max of [5, 6, 7]) {
			assert.deepEqual(cutText("ab\u{1f600}", max), { text: "ab", cut: true }, String(max));
		}
		assert.deepEqual(cutText("ab\u{1f600}", 8), { text: "ab\u{1f600}", cut: false });
		assert.deepEqual(cutText("\u{1f600}\u{1f600}", 9), { text: "\u{1f600}", cut: true });
	});
	it("T17 never splits a character of two or three bytes", () => {
		assert.deepEqual(cutText("a\u00e9", 4), { text: "a", cut: true });
		assert.deepEqual(cutText("a\u20ac", 5), { text: "a", cut: true });
	});
	it("T17 cuts a long text of every kind of character to just within the limit", () => {
		const text = CHARACTERS.map(([, character]) => character)
			.join("")
			.repeat(50_000);
		const { text: kept, cut } = cutText(text, ANSWER_MAX_BYTES);
		assert.equal(cut, true);
		assert.ok(text.startsWith(kept));
		assert.ok(sizeOf(kept) <= ANSWER_MAX_BYTES);
		assert.ok(sizeOf(text.slice(0, kept.length + 2)) > ANSWER_MAX_BYTES);
	});
});

describe("Q8: versions", () => {
	const named = (versions: number[]) => [
		() => readAnswer("close", { ok: true, closed: true, terms: { ...terms, versions } }),
		() => readUnsupportedVersion({ versions }),
	];

	it("Q8 speaks version 1 and says so to a version it does not speak", () => {
		assert.equal(VERSION, 1);
		assert.deepEqual(VERSIONS, [1]);
		assert.deepEqual(UNSUPPORTED_VERSION, { versions: [1] });
		assert.deepEqual(readUnsupportedVersion(JSON.parse(JSON.stringify(UNSUPPORTED_VERSION))), UNSUPPORTED_VERSION);
	});
	it("Q8 reads versions it does not speak, 1 to 20 of them, highest first", () => {
		const twenty = Array.from({ length: 20 }, (_, at) => 20 - at);
		for (const versions of [[2], [2, 1], twenty.slice(1), twenty]) {
			for (const read of named(versions)) assert.doesNotThrow(read);
		}
		for (const versions of [[], [21, ...twenty], [1, 2], [1, 1], [0], [1.5], [2 ** 53]]) {
			for (const read of named(versions)) assert.throws(read, refused, JSON.stringify(versions));
		}
	});
	it("Q8 refuses anything else beside the versions", () => {
		for (const value of [{}, { versions: [1], ok: false }, { versions: "1" }, null, [1]]) {
			assert.throws(() => readUnsupportedVersion(value), refused, JSON.stringify(value));
		}
	});
});
