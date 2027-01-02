/**
 * Wraps untrusted `text` in an XML-style block with a trusted `tag` and origin `notice`.
 *
 * In `text`, ASCII, fullwidth and small less-than signs and U+226E become `&lt;`.
 */
export function markedBlock(tag: string, notice: string, text: string): string {
	// Decomposition and removal of combining marks can expose the bracket in U+226E.
	return `<${tag}>\n${notice}\n${text.replace(/[<\u226E\uFF1C\uFE64]/g, "&lt;")}\n</${tag}>`;
}
