import { imageLinks, Markdown } from "@earendil-works/elanor-markdown/react";
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { PeerReportData } from "../contract.ts";

/** Draws a peer report's origin, outcome and optional answer in the transcript. */
export function ReportEntry({ entry: { data } }: EntryRendererProps<PeerReportData>) {
	return (
		<section>
			<p>{data.from}</p>
			<p>{data.task}</p>
			<p>{data.status}</p>
			{data.text === undefined ? null : <Markdown text={data.text} components={imageLinks} />}
		</section>
	);
}
