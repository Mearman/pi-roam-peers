const FIRST_DELAY_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_JITTER_FRACTION = 1 / 5;

/**
 * The delay before trying again (T9), in milliseconds. `attempt` counts from zero after the first failed attempt, `sinceLastAnswerMs` measures from the last authenticated answer, and `random` is a supplied sample in [0, 1].
 * Jitter takes off up to a fifth of the capped delay.
 */
export function nextDelay(attempt: number, sinceLastAnswerMs: number, random: number): number {
	const ceiling = sinceLastAnswerMs >= DAY_MS ? HOUR_MS : MINUTE_MS;
	const delay = Math.min(FIRST_DELAY_MS * 2 ** attempt, ceiling);
	return delay * (1 - random * MAX_JITTER_FRACTION);
}
