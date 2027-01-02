import assert from "node:assert/strict";
import { it } from "node:test";
import { nextDelay } from "../src/core/backoff.ts";

const DAY = 24 * 60 * 60 * 1_000;

it("T9 doubles from one second and caps at one minute until a day without an authenticated answer", () => {
	const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000];
	for (const [attempt, delay] of delays.entries()) {
		assert.equal(nextDelay(attempt, DAY - 1, 0), delay);
		assert.equal(nextDelay(attempt, DAY - 1, 0.5), delay * 0.9);
	}
});

it("T9 raises the ceiling to one hour after a day and bounds even very large attempt counts", () => {
	assert.equal(nextDelay(0, DAY, 0), 1_000);
	assert.equal(nextDelay(6, DAY, 0), 64_000);
	assert.equal(nextDelay(11, DAY, 0), 2_048_000);
	assert.equal(nextDelay(12, DAY, 0), 3_600_000);
	assert.equal(nextDelay(Number.MAX_SAFE_INTEGER, DAY, 1), 2_880_000);
	assert.equal(nextDelay(Number.MAX_SAFE_INTEGER, 0, 1), 48_000);
});
