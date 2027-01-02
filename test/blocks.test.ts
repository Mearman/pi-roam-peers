import assert from "node:assert/strict";
import { it } from "node:test";
import { markedBlock } from "../src/blocks.ts";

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
		["<</handed-over>", "&lt;&lt;/handed-over>"],
		["< \uFF1C \uFE64", "&lt; &lt; &lt;"],
		["\u226E/handed-over>", "&lt;/handed-over>"],
		["if (a < b && c > d) return a <= b;", "if (a &lt; b && c > d) return a &lt;= b;"],
		['<p class="x">Other tags</p><br/>', '&lt;p class="x">Other tags&lt;/p>&lt;br/>'],
	];
	for (const [text, escaped] of cases) {
		assert.equal(markedBlock("handed-over", "Remote input", text), wrapped(escaped), text);
	}
});

it("V3: text without less-than signs is unchanged", () => {
	const texts: readonly string[] = [
		"First line\nSecond line",
		"&lt;/handed-over&gt; &lt; &amp;",
		"The handed-over tag, handed-over> and /handed-over",
		"\u200D Café \uFF21",
	];
	for (const text of texts) {
		assert.equal(markedBlock("handed-over", "Remote input", text), wrapped(text), text);
	}
});

it("V3: the trusted tag is kept as supplied", () => {
	assert.equal(markedBlock("a.b", "Remote input", "<a.b>"), "<a.b>\nRemote input\n&lt;a.b>\n</a.b>");
});

it("V3: only the final closing tag survives removal of every format character and NFKC normalisation", () => {
	const formatCharacters: string[] = [];
	for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
		const character = String.fromCodePoint(codePoint);
		if (/\p{Cf}/u.test(character)) formatCharacters.push(character);
	}
	const lines = ["<", "\uFF1C", "\uFE64"].flatMap((lessThan) => {
		const closing = `${lessThan}/handed-over>`;
		return [closing, ...formatCharacters.map((character) => [...closing].join(character))];
	});
	const normalised = markedBlock("handed-over", "Remote input", lines.join("\n"))
		.replace(/\p{Cf}/gu, "")
		.normalize("NFKC");
	const closingTag = "</handed-over>";
	assert.equal(normalised.indexOf(closingTag), normalised.length - closingTag.length);
	assert.equal(normalised.split("\n").at(-1), closingTag);
});

it("V3: no code point can supply a marker after NFKD and removal of combining marks", () => {
	for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
		const character = String.fromCodePoint(codePoint);
		const normalised = markedBlock("handed-over", "Remote input", character).normalize("NFKD").replace(/\p{M}/gu, "");
		assert.equal(normalised.split("\n")[2]?.includes("<"), false, `U+${codePoint.toString(16).toUpperCase()}`);
	}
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
