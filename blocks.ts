/**
 * Wraps untrusted `text` in an XML-style block with a trusted `tag` and origin `notice`.
 *
 * In `text`, a `<` that is followed, with any white space between, by an optional `/` and `tag` in any case becomes `&lt;`. Nothing else of it changes.
 */
export function markedBlock(tag: string, notice: string, text: string): string {
	// Written out because the type library of the plugin's shared tsconfig does not declare `RegExp.escape`.
	const name = tag.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
	// White space after the slash belongs to the slash's group: two adjacent `\s*` would backtrack quadratically on a long run of it.
	const marker = new RegExp(`<(?=\\s*(?:/\\s*)?${name})`, "gi");
	return `<${tag}>\n${notice}\n${text.replace(marker, "&lt;")}\n</${tag}>`;
}
