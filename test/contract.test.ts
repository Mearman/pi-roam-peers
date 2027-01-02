// `src/contract.ts` takes what a link allows, how long it lasts and what its servers are called from `src/core/limits.ts`, so the code and the kinds accept the same values.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import {
	DEFAULT_LIFE_DAYS,
	DEFAULT_LIMITS,
	Id,
	LifeDays,
	Limits,
	MAX_LIFE_DAYS,
	Name,
	Text,
	Time,
} from "../src/contract.ts";
import * as core from "../src/core/limits.ts";

describe("the kinds and src/core/ share one definition", () => {
	it("L4 takes the limits and their defaults from src/core/", () => {
		assert.equal(Limits, core.LimitsSchema);
		assert.equal(DEFAULT_LIMITS, core.DEFAULT_LIMITS);
	});
	it("L6 takes the default and longest life from src/core/", () => {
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
	it("T9 takes the id of a task or an input from src/core/", () => {
		assert.equal(Id, core.IdSchema);
		const id = compile(Id);
		assert.equal(id.check("0190b6a2-7c1e-4d3a-9f10-2b7c5e8a1d44"), true);
		assert.equal(id.check("0190B6A2-7C1E-4D3A-9F10-2B7C5E8A1D44"), false);
	});
	it("Q7 takes the size of a text from src/core/", () => {
		assert.equal(Text, core.TextSchema);
		const text = compile(Text);
		assert.equal(text.check("a".repeat(core.TEXT_MAX_BYTES)), true);
		assert.equal(text.check("a".repeat(core.TEXT_MAX_BYTES + 1)), false);
		assert.equal(text.check(""), false);
	});
	it("L6 takes a moment from src/core/", () => {
		assert.equal(Time, core.TimeSchema);
	});
});
