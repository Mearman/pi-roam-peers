import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { Sources } from "../src/discovery/sources.ts";

/** Gives the page harness address, directory and failure results from independent sources. */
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
			name: "directory",
			title: "Directory source",
			async *search() {
				yield { source: "directory", name: "Listed Pi", id: "listed" };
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
