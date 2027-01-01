// What a link allows, how long it lasts and what its servers may be called, as the code and the messages carry them.

import { bool, int, obj, type Static, str } from "@earendil-works/pi-schema";

/** What a link allows. */
export const LimitsSchema = obj({
	followUps: bool(),
	tasksAtOnce: int({ minimum: 1, maximum: 20 }),
	onward: bool(),
});

export type Limits = Static<typeof LimitsSchema>;

export const DEFAULT_LIMITS: Readonly<Limits> = { followUps: true, tasksAtOnce: 3, onward: false };

export const DEFAULT_LIFE_DAYS = 30;

export const MAX_LIFE_DAYS = 365;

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
