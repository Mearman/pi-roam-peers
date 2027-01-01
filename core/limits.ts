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

/** A name a server states about itself: 1 to 80 characters without control characters. */
export const NameSchema = str({ minLength: 1, maxLength: 80, pattern: "^\\P{Cc}*$" });
