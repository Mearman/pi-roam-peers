// What a link allows, how long it lasts and what its servers may be called. The codes, the messages and `contract.ts` all take them from here.

import { bool, int, obj, type Static, str } from "@earendil-works/pi-schema";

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

/**
 * A name a server or a person gave: 1 to 80 characters that read as one line, in the order written (V3).
 *
 * It refuses control characters (Cc), lone surrogates (Cs), line and paragraph separators (Zl, Zp) and the bidirectional controls. The joiners U+200C and U+200D stay, which emoji and several scripts need.
 */
export const NameSchema = str({
	minLength: 1,
	maxLength: 80,
	pattern: "^[^\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]*$",
});
