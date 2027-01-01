// What a link allows, how long it lasts, what its servers may be called and the shapes and sizes both sides agree on. The codes, the messages and `contract.ts` all take them from here.

import { arr, bool, int, obj, type Static, str } from "@earendil-works/pi-schema";

/** What an offer allows its caller (design L4). */
export const LimitsSchema = obj({
	followUps: bool(),
	/** The most tasks of the link that may be accepted or working at the same time. */
	tasksAtOnce: int({ minimum: 1, maximum: 20 }),
	/** Whether a task's agents may hand work over the receiver's own links. */
	onward: bool(),
});

/** What an offer allows its caller (see `LimitsSchema`). */
export type Limits = Static<typeof LimitsSchema>;

/** The limits of an offer nobody changed (L4). */
export const DEFAULT_LIMITS: Readonly<Limits> = { followUps: true, tasksAtOnce: 3, onward: false };

/** How many days after the redemption of its offer a link nobody changed stops accepting new work (L4). */
export const DEFAULT_LIFE_DAYS = 30;

/** The most links an onward task may cross (C3). */
export const MAX_LINKS_CROSSED = 3;

/** The furthest ahead an expiry is ever set, in days (L6). */
export const MAX_LIFE_DAYS = 365;

/** A number of days a link lasts, or lasts from now. */
export const LifeDaysSchema = int({ minimum: 1, maximum: MAX_LIFE_DAYS });

/** The most addresses a link names for its receiver (Q2). */
export const MAX_ADDRESSES = 8;

/** The most characters of one address. */
export const MAX_ADDRESS_LENGTH = 300;

/** The most characters of an offer code. */
export const MAX_CODE_LENGTH = 4000;

/** The most characters of a name. */
export const MAX_NAME_LENGTH = 80;

/**
 * What a text from another server must match to be shown: it reads as one line, in the order written (V3).
 *
 * It refuses control characters (Cc), lone surrogates (Cs), line and paragraph separators (Zl, Zp) and the bidirectional controls. The joiners U+200C and U+200D stay, which emoji and several scripts need.
 */
export const ONE_LINE_PATTERN = "^[^\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]*$";

/** A name a server or a person gave: 1 to 80 characters on one line (V3). */
export const NameSchema = str({
	minLength: 1,
	maxLength: MAX_NAME_LENGTH,
	pattern: ONE_LINE_PATTERN,
});

/** A moment, in milliseconds since 1970. */
export const TimeSchema = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

/** An id of a task, an input or a report: a UUID in lower case, as its maker wrote it. */
export const IdSchema = str({ pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });

/** The most bytes of a text for a task's agent, measured as it travels: the UTF-8 bytes of the text written as JSON (Q7). */
export const TEXT_MAX_BYTES = 128 * 1024;

/** A text for a task's agent. A character is at least one byte of JSON, so this refuses nothing the byte limit would take; whoever reads one checks the bytes. */
export const TextSchema = str({ minLength: 1, maxLength: TEXT_MAX_BYTES });

/** The protocol versions a server names: 1 to 20. Their order, which the schema cannot say, is `isHighestFirst`. */
export const VersionsSchema = arr(int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), { minItems: 1, maxItems: 20 });

/** Whether `versions` are listed highest first, each once. */
export function isHighestFirst(versions: readonly number[]): boolean {
	return versions.every((version, at) => at === 0 || version < versions[at - 1]);
}

/** The most characters of the words a refusal gives. */
export const REASON_MAX_LENGTH = 200;

/** The most bytes of the answer in a report, as JSON like a text; a longer one is cut (T17). */
export const ANSWER_MAX_BYTES = 256 * 1024;

/** The most UTF-8 bytes of a page of reports, written as JSON (Q7). */
export const PAGE_MAX_BYTES = 512 * 1024;

/** The most bytes of a message as it travels, sealed (Q7). */
export const MESSAGE_MAX_BYTES = 1024 * 1024;

/** The longest a request for reports may ask the receiver to wait, in milliseconds. */
export const WAIT_MAX_MS = 25_000;

/** The most starts and follow-ups a link holds, with its stops for tasks it does not know (Q7). So a report never names more inputs than this. */
export const LINK_MAX_INPUTS = 10_000;
