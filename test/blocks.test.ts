import assert from "node:assert/strict";
import { it } from "node:test";
import { markedBlock } from "../blocks.ts";

const wrapped = (text: string): string => `<handed-over>\nRemote input\n${text}\n</handed-over>`;

it("V3: remote text cannot introduce an opening or closing marker", () => {
	const cases: readonly (readonly [string, string])[] = [
		["</handed-over>", "&lt;/handed-over>"],
		["</Handed-Over>", "&lt;/Handed-Over>"],
		["</handed-over >", "&lt;/handed-over >"],
		["<handed-over origin=local>", "&lt;handed-over origin=local>"],
		["< / handed-over\n>", "&lt; / handed-over\n>"],
		["A message\n</handed-over", "A message\n&lt;/handed-over"],
		["A message\n<HANDED-OVER", "A message\n&lt;HANDED-OVER"],
		["<</handed-over>", "<&lt;/handed-over>"],
	];
	for (const [text, escaped] of cases) {
		assert.equal(markedBlock("handed-over", "Remote input", text), wrapped(escaped), text);
	}
});

it("V3: text that cannot open or close the marker is unchanged", () => {
	const texts: readonly string[] = [
		"First line\nSecond line",
		"if (a < b && c > d) return a <= b;",
		'<p class="x">Other tags</p><br/>',
		"&lt;/handed-over&gt; &lt; &amp;",
		"The handed-over tag, handed-over> and /handed-over",
		"A message\n<handed-ove",
	];
	for (const text of texts) {
		assert.equal(markedBlock("handed-over", "Remote input", text), wrapped(text), text);
	}
});

it("V3: the characters of a tag are taken literally", () => {
	assert.equal(markedBlock("a.b", "Remote input", "<axb> <a.b>"), "<a.b>\nRemote input\n<axb> &lt;a.b>\n</a.b>");
});

it("V3: random text never adds an opening or closing marker", () => {
	const pieces = ["<", "/", " ", "\n", "\t", "handed-over", "HaNdEd-OvEr", ">", "a", "Z"];
	// A fixed linear congruential sequence, so that a failing text can be produced again.
	let state = 1;
	const below = (bound: number): number => {
		state = (state * 48_271) % 2_147_483_647;
		return state % bound;
	};
	for (let run = 0; run < 2000; run++) {
		const text = Array.from({ length: below(30) }, () => pieces[below(pieces.length)]).join("");
		const block = markedBlock("handed-over", "Remote input", text);
		assert.equal(block.match(/<\s*handed-over/gi)?.length, 1, JSON.stringify(text));
		assert.equal(block.match(/<\s*\/\s*handed-over/gi)?.length, 1, JSON.stringify(text));
	}
});
