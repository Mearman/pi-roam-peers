// What a caller asks over a link and what the receiver answers: the plaintext of the sealed messages, and the one answer that is not sealed.
// A reader takes a value parsed from JSON and answers it typed. It throws `CoreError("bad-message")` for anything else, an unknown field included.

import {
	arr,
	bool,
	compile,
	int,
	lit,
	obj,
	oneOf,
	opt,
	type Schema,
	type Static,
	str,
	union,
	type Validator,
} from "@earendil-works/pi-schema";
import { CoreError } from "./error.ts";
import {
	ANSWER_MAX_BYTES,
	IdSchema,
	isHighestFirst,
	LINK_MAX_INPUTS,
	LimitsSchema,
	NameSchema,
	ONE_LINE_PATTERN,
	PAGE_MAX_BYTES,
	REASON_MAX_LENGTH,
	TEXT_MAX_BYTES,
	TextSchema,
	TimeSchema,
	VersionsSchema,
	WAIT_MAX_MS,
} from "./limits.ts";

/** The protocol version spoken here. */
export const VERSION = 1;

/** Every protocol version spoken here, highest first (Q8). */
export const VERSIONS: readonly number[] = [VERSION];

/** What a server answers, unsealed, to a message of a version it does not speak (Q8). */
export const UNSUPPORTED_VERSION = { versions: [...VERSIONS] };

/** For each refusal, whether it is for now, so that the same request may be taken later, and whether the receiver records it against the id of the start or input it refuses (T7). */
const REFUSALS = {
	busy: { forNow: true, recorded: false },
	no_room: { forNow: false, recorded: true },
	unavailable: { forNow: true, recorded: false },
	/** A request other than `confirm` and `close` over a link that is not confirmed yet (F6). */
	waiting: { forNow: true, recorded: false },
	expired: { forNow: false, recorded: true },
	not_allowed: { forNow: false, recorded: true },
	ended: { forNow: false, recorded: true },
	too_many_links: { forNow: false, recorded: true },
	invalid: { forNow: false, recorded: true },
	/** Needs no record, because the answer never changes (Q7). */
	full: { forNow: false, recorded: false },
	/** Changes nothing (Q4). */
	conflict: { forNow: false, recorded: false },
	unknown_task: { forNow: false, recorded: false },
	revoked: { forNow: false, recorded: false },
	/** The link ended because one of its two sides went back to older records (R2). */
	gone_back: { forNow: false, recorded: false },
} as const satisfies Record<string, { forNow: boolean; recorded: boolean }>;

/** Why a request was refused. */
export type RefusalCode = keyof typeof REFUSALS;

/** The codes whose `Field` in the table is `Value`. */
type CodesWith<Field extends "forNow" | "recorded", Value extends boolean> = {
	[Code in RefusalCode]: (typeof REFUSALS)[Code][Field] extends Value ? Code : never;
}[RefusalCode];

// `Object.keys` answers `string[]`; the keys of this constant are exactly `RefusalCode`.
const CODES = Object.keys(REFUSALS) as RefusalCode[];
const FOR_NOW = CODES.filter((code): code is CodesWith<"forNow", true> => REFUSALS[code].forNow);
const FOR_GOOD = CODES.filter((code): code is CodesWith<"forNow", false> => !REFUSALS[code].forNow);
export const RECORDED = CODES.filter((code): code is CodesWith<"recorded", true> => REFUSALS[code].recorded);

/** Whether a refusal with `code` is for now: the same request may be taken later. */
export function isForNow(code: RefusalCode): boolean {
	return REFUSALS[code].forNow;
}

/** Whether the receiver records a refusal with `code` against the id of the start or input it refuses. */
export function isRecorded(code: RefusalCode): boolean {
	return REFUSALS[code].recorded;
}

const CountSchema = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const ordinal = () => int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });

export const TaskRequestSchema = union([
	obj({
		op: lit("start"),
		/** Also the id of the task's first input, which is `text`. */
		task: IdSchema,
		/** How many links the task has crossed, counting this one (C3). */
		crossed: ordinal(),
		/** Who asked, as the caller states it (V2). */
		asker: NameSchema,
		/** The task's name, as the caller gave it. */
		name: opt(NameSchema),
		text: TextSchema,
	}),
	obj({ op: lit("input"), task: IdSchema, input: IdSchema, text: TextSchema }),
	obj({ op: lit("stop"), task: IdSchema }),
]);

const RequestSchema = union([
	obj({ op: lit("confirm") }),
	TaskRequestSchema,
	obj({
		op: lit("reports"),
		/** The last report the caller holds, absent while it holds none. */
		after: opt(obj({ number: ordinal(), id: IdSchema })),
		/** How long the receiver may wait for a report before it answers with none, in milliseconds. */
		wait: int({ minimum: 0, maximum: WAIT_MAX_MS }),
	}),
	obj({ op: lit("close"), reason: opt(lit("gone_back")) }),
]);

/** What a caller asks over a link, tagged by `op`. */
export type Request = Static<typeof RequestSchema>;

/** What every report says: its number in the link's list and its own id (T12), the task and when. */
const head = { number: ordinal(), id: IdSchema, task: IdSchema, at: TimeSchema } as const;

/** What the end of a task leaves undone: the input it cut short, those it dropped and the tasks handed on that are not confirmed as ended (T12, T19). */
const left = {
	cutShort: arr(IdSchema, { maxItems: 1 }),
	dropped: arr(IdSchema, { maxItems: LINK_MAX_INPUTS }),
	handedOn: CountSchema,
} as const;

export const ReportSchema = union([
	obj({ kind: lit("accepted"), ...head }),
	// Two shapes of one kind, so that an answer and silence cannot both be said. A task's first input has the task's id.
	union([
		obj({
			kind: lit("ended"),
			...head,
			input: IdSchema,
			// `readAnswer` checks the bytes.
			answer: str({ maxLength: ANSWER_MAX_BYTES }),
			/** Whether the answer was longer and is cut at the limit (T17). */
			cut: bool(),
		}),
		obj({ kind: lit("ended"), ...head, input: IdSchema, silent: lit(true) }),
	]),
	obj({ kind: lit("failed"), ...head, reason: oneOf(["no-session", "no-model", "error", "unclear"]), ...left }),
	obj({ kind: lit("stopped"), ...head, by: oneOf(["caller", "receiver"]), ...left }),
	/** No further confirmation of the tasks handed on can come; `left` could not be confirmed (T19). */
	obj({ kind: lit("handed-on-settled"), ...head, left: CountSchema }),
]);

/** One numbered fact about a task, tagged by `kind`. */
export type Report = Static<typeof ReportSchema>;

/** The link terms carried in a redemption answer and in every answer over the link. */
export const TermsSchema = obj({
	limits: LimitsSchema,
	expiresAt: TimeSchema,
	/** Grows with every change of the limits or the expiry (L6). */
	revision: CountSchema,
	versions: VersionsSchema,
});

/** What of its link every sealed answer carries, as it is then. */
export type Terms = Static<typeof TermsSchema>;

// The words are the receiver's and untrusted (V3).
const words = str({ maxLength: REASON_MAX_LENGTH, pattern: ONE_LINE_PATTERN });
const refusal = { ok: lit(false), text: words, terms: TermsSchema } as const;
const RefusedForNow = obj({ ...refusal, code: oneOf(FOR_NOW), forNow: lit(true) });
const RefusedForGood = obj({ ...refusal, code: oneOf(FOR_GOOD), forNow: lit(false) });

const done = { ok: lit(true), terms: TermsSchema } as const;

/** The answers a request may get: one of `taken`, or a refusal. */
const answers = <const S extends readonly Schema[]>(...taken: S) => union([...taken, RefusedForNow, RefusedForGood]);

const recorded = obj({ ...done, recorded: lit(true) });

const AnswerSchemas = {
	confirm: answers(obj(done)),
	start: answers(recorded),
	input: answers(recorded),
	stop: answers(
		recorded,
		// A start that was refused for good, answered with that refusal: no report follows (T22).
		obj({ ...done, outcome: lit("refused"), reason: oneOf(RECORDED) }),
		// A task a full link does not hold, which can no longer start (Q7).
		obj({ ...done, outcome: lit("stopped") }),
	),
	reports: answers(obj({ ...done, reports: arr(ReportSchema) })),
	close: answers(obj({ ...done, closed: lit(true) })),
};

// A mapped type, so that TypeScript knows an answer to any one request is one of all the answers.
type Answers = { [Op in Request["op"]]: Static<(typeof AnswerSchemas)[Op]> };

/** What the receiver answers to the request `Op`. */
export type Answer<Op extends Request["op"] = Request["op"]> = Answers[Op];

const requests = compile(RequestSchema);
const validators: { [Op in Request["op"]]: Validator<Answer<Op>> } = {
	confirm: compile(AnswerSchemas.confirm),
	start: compile(AnswerSchemas.start),
	input: compile(AnswerSchemas.input),
	stop: compile(AnswerSchemas.stop),
	reports: compile(AnswerSchemas.reports),
	close: compile(AnswerSchemas.close),
};
const unsupported = compile(obj({ versions: VersionsSchema }));

/** The size of `text` as it travels and as every limit on a text counts it: the UTF-8 bytes of the text written as JSON, its quotes included. */
export function sizeOf(text: string): number {
	return Buffer.byteLength(JSON.stringify(text));
}

/** The request `value` is. Throws `CoreError("bad-message")` for anything else, a text over 131,072 bytes by `sizeOf` included. */
export function readRequest(value: unknown): Request {
	if (!requests.check(value) || ("text" in value && sizeOf(value.text) > TEXT_MAX_BYTES)) {
		throw new CoreError("bad-message");
	}
	return value;
}

/** Whether `reports` are a page that may be sent: every answer within its limit, and the whole, written as JSON, within the page's. */
function isPage(reports: readonly Report[]): boolean {
	return (
		reports.every((report) => !("answer" in report) || sizeOf(report.answer) <= ANSWER_MAX_BYTES) &&
		Buffer.byteLength(JSON.stringify(reports)) <= PAGE_MAX_BYTES
	);
}

/** What of an answer its schema cannot say: the order of the versions and the bytes of a page. */
function isWithinBounds(answer: Answer): boolean {
	return isHighestFirst(answer.terms.versions) && (!("reports" in answer) || isPage(answer.reports));
}

/** The answer to the request `op` that `value` is. Throws `CoreError("bad-message")` for anything else, an answer or a page of reports over its limit of bytes included. */
export function readAnswer<Op extends Request["op"]>(op: Op, value: unknown): Answer<Op> {
	const validator: Validator<Answer<Op>> = validators[op];
	if (!validator.check(value) || !isWithinBounds(value)) throw new CoreError("bad-message");
	return value;
}

/** The versions a server names when it does not speak the one it was sent. Throws `CoreError("bad-message")` for anything else. Nothing authenticates it, so it ends nothing (Q8). */
export function readUnsupportedVersion(value: unknown): { versions: number[] } {
	if (!unsupported.check(value) || !isHighestFirst(value.versions)) throw new CoreError("bad-message");
	return value;
}

/**
 * `text` cut so that its `sizeOf` is at most `maxBytes`, and whether anything was cut (T17). `maxBytes` is at least 2, the size of an empty text.
 *
 * It cuts between characters, never inside one. A character here is a code point, so a cut may part an emoji from its joiner.
 */
export function cutText(text: string, maxBytes: number): { text: string; cut: boolean } {
	if (sizeOf(text) <= maxBytes) return { text, cut: false };
	// JSON writes each code point by itself, so the sizes of the characters add up, in one pass over the text.
	const quotes = sizeOf("");
	let size = quotes;
	let end = 0;
	for (const character of text) {
		size += sizeOf(character) - quotes;
		if (size > maxBytes) break;
		end += character.length;
	}
	return { text: text.slice(0, end), cut: true };
}
