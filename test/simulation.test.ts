import assert from "node:assert/strict";
import { test } from "node:test";
import { type Counts, examples, runSeed, SEEDS } from "./simulation.ts";

for (const [seed, example] of examples.entries()) {
	test(example.name, () => {
		const counts = runSeed(seed);
		if (example.expected === undefined) return;
		for (const [key, expected] of Object.entries(example.expected)) {
			// The expectation names a field of the same Counts type as the run.
			assert.equal(counts[key as keyof Counts], expected, key);
		}
	});
}

test("T9 seed 500324 repeats an acknowledged stop after the receiver goes back", () => {
	runSeed(500_324);
});

test("R2 seed 2921 detects a receiver that reports work on a refused input after a restore", () => {
	assert.equal(runSeed(2_921).r2Closures, 1);
});

test("T8 T11 T13 T18 T20 T22 Q3 R2 the linked stores come to rest after network and process faults", (context) => {
	const count = process.argv[2] === undefined ? SEEDS : Number(process.argv[2]);
	assert.ok(Number.isSafeInteger(count) && count > 0, "Pass a positive number of seeds");
	const first = process.argv[3] === undefined ? 0 : Number(process.argv[3]);
	assert.ok(
		Number.isSafeInteger(first) && first >= 0 && first + count <= 2 ** 32,
		"Pass a first seed in the range 0 to 2^32 - 1",
	);
	const totals: Counts = {
		steps: 0,
		commits: 0,
		crashes: 0,
		requestLosses: 0,
		answerLosses: 0,
		repeats: 0,
		reorders: 0,
		restores: 0,
		restoredPlacements: 0,
		r2Closures: 0,
	};
	// The literal totals object above contains every counter and only those counters.
	const counters = Object.keys(totals) as (keyof Counts)[];
	for (let seed = first; seed < first + count; seed++) {
		const counts = runSeed(seed);
		for (const key of counters) totals[key] += counts[key];
	}
	if (first === 0 && count === SEEDS) for (const key of counters) assert.ok(totals[key] > 0, `No coverage for ${key}`);
	context.diagnostic(`${count} seeds: ${JSON.stringify(totals)}`);
});
