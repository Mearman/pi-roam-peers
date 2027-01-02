import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { PeerReportData } from "../contract.ts";

/** Draws a peer report's origin, outcome and optional answer in the transcript. */
export function ReportEntry({ entry: { data } }: EntryRendererProps<PeerReportData>) {
	return (
		<section>
			<p>{data.from}</p>
			<p>{data.task}</p>
			<p>{data.status}</p>
			{data.text === undefined ? null : (
				<div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{data.text}</div>
			)}
		</section>
	);
}
