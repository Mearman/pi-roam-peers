import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { Sources } from "../discovery/sources.ts";

/** Feeds the page harness's real server one suggestion and one independent source failure. */
export function registerScriptedSources(self: FacetSelf): void {
	self.contribute(Sources, [
		{
			name: "example",
			title: "Scripted source",
			async *search() {
				yield { source: "example", name: "Scripted Pi", address: "http://127.0.0.1:1" };
			},
		},
		{
			name: "failing",
			title: "Failing source",
			search() {
				throw new Error("Source unavailable");
			},
		},
	]);
}
