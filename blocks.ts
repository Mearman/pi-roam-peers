/** Wraps untrusted `text` in an XML-style block with a trusted `tag` and origin `notice`. */
export function markedBlock(tag: string, notice: string, text: string): string {
	const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
	return `<${tag}>\n${notice}\n${escaped}\n</${tag}>`;
}
