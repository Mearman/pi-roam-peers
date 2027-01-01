// `contract.ts` takes what a link allows, how long it lasts and what its servers are called from `core/limits.ts`, so the code and the kinds accept the same values.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS, LifeDays, Limits, MAX_LIFE_DAYS, Name } from "../contract.ts";
import * as core from "../core/limits.ts";

describe("the kinds and core/ share one definition", () => {
	it("L4 takes the limits and their defaults from core/", () => {
		assert.equal(Limits, core.LimitsSchema);
		assert.equal(DEFAULT_LIMITS, core.DEFAULT_LIMITS);
	});
	it("L6 takes the default and longest life from core/", () => {
		assert.equal(LifeDays, core.LifeDaysSchema);
		assert.equal(DEFAULT_LIFE_DAYS, core.DEFAULT_LIFE_DAYS);
		assert.equal(MAX_LIFE_DAYS, core.MAX_LIFE_DAYS);
	});
	it("V3 bounds a name in a kind as in a code", () => {
		assert.equal(Name, core.NameSchema);
		const name = compile(Name);
		assert.equal(name.check("Workstation"), true);
		assert.equal(name.check("a\u202eb"), false);
		assert.equal(name.check(""), false);
	});
});
