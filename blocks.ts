/**
 * Wraps untrusted `text` in an XML-style block with a trusted `tag` and origin `notice`.
 *
 * In `text`, each less-than sign, including its fullwidth and small forms, becomes `&lt;`.
 */
export function markedBlock(tag: string, notice: string, text: string): string {
	// A reader that removes format characters or normalises compatibility forms still needs a literal bracket to see a marker.
	return `<${tag}>\n${notice}\n${text.replace(/[<\uFF1C\uFE64]/g, "&lt;")}\n</${tag}>`;
}
