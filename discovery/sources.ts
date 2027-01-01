import { type FacetHost, keyedEntries, type PiRoamPrincipal, type TableItem } from "@earendil-works/pi-roam/v1";
import { peersPlugin } from "../plugin.ts";

/** A source's unverified suggestion. The address must be a bare origin. */
export type Candidate = { readonly source: string; readonly name: string; readonly address: string };

/** A server-side source. Its iterator stops its work when the search's signal aborts. */
export type Source = {
	readonly name: string;
	readonly title: string;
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
