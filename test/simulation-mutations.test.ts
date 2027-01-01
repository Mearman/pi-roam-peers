import assert from "node:assert/strict";
import { test } from "node:test";
import { type Mutation, minimise, SEEDS, schedule, simulate, Violation } from "./simulation.ts";

const mutants = {
	"place-before-recording": "T7",
	"forget-unknown-stop": "T18",
	"resend-confirmed": "T11",
	"trust-stranger": "Q6",
	"record-busy": "T3",
	"report-number-only": "R2",
	"deliver-without-id": "T15",
	"forget-refusal": "T7",
	"settle-on-stop-ask": "T22",
	"skip-recorded-stop": "T9",
	"settle-overtaken-start": "T18",
	"ignore-report-for-refused-input": "R2",
} satisfies Record<Mutation, string>;

for (const mutation in mutants) {
	// Every key comes from the exhaustive mutation table above.
	const name = mutation as Mutation;
	const rule = mutants[name];
	test(`${rule} rejects ${name} within ${SEEDS} seeds`, (context) => {
		for (let seed = 0; seed < SEEDS; seed++) {
			const { steps, reserved } = schedule(seed);
			try {
				simulate(steps, reserved, name);
			} catch (error) {
				if (!(error instanceof Violation) || error.rule !== rule) throw error;
				const witness = minimise(steps, reserved, error, name);
				simulate(witness, reserved);
				assert.throws(() => simulate(witness, reserved, name), { message: error.message });
				context.diagnostic(`Seed ${seed}, ${witness.length} steps: ${JSON.stringify(witness)}`);
				return;
			}
		}
		assert.fail(`Surviving mutation ${name}`);
	});
}
