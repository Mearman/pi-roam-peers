import { type FacetHost, keyedEntries, type PiRoamPrincipal, type TableItem } from "@earendil-works/pi-roam/v1";
import { peersPlugin } from "../plugin.ts";
import type { FailureReason } from "./contract.ts";

/** A source's unverified suggestion. An address is a bare origin, and a directory entry has only a source-local id. */
export type Candidate = { readonly source: string; readonly name: string } & (
	| { readonly address: string }
	| { readonly id: string }
);

/** A source that could not list its entries, with a safe reason for the search page. */
export class SourceUnavailable extends Error {
	readonly reason: FailureReason;

	constructor(reason: SourceUnavailable["reason"]) {
		super(reason);
		this.reason = reason;
	}
}

/** A server-side source. Its iterator stops its work when the search's signal aborts. */
export type Source = {
	readonly name: string;
	readonly title: string;
	/** Maximum address suggestions to show after ranking by greeting outcome. */
	readonly maxCandidates?: number;
	search(ctx: { readonly signal: AbortSignal }): AsyncIterable<Candidate>;
};

/** Server facets contribute sources here, keyed by their name. */
export const Sources = peersPlugin.registry<readonly Source[], ReadonlyMap<string, TableItem<Source>>>(
	"discovery-sources",
	{ version: 1 },
);

/** Serves the source registry. Each search takes a snapshot of its current sources. */
export function serveSources(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Sources, {
		compose: (table, { report }) =>
			keyedEntries(table, (sources) => Object.fromEntries(sources.map((source) => [source.name, source])), report),
	});
}
