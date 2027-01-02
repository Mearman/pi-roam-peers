import { arr, bool, obj, oneOf, type Static, str } from "@earendil-works/pi-roam/v1";
import { MAX_NAME_LENGTH } from "../core/limits.ts";
import { peersPlugin } from "../plugin.ts";

export const HELLO_PATH = peersPlugin.route("hello");

const text = str({ max: MAX_NAME_LENGTH });
const suggestion = obj({ source: text, title: text, name: text, address: text, greeted: bool() });
const failureReason = oneOf(
	"failed",
	"timed-out",
	"not-installed",
	"not-running",
	"signed-out",
	"not-offered",
	"unreachable",
);

/** A reason a source can report to the search UI without exposing its output. */
export type FailureReason = Static<typeof failureReason>;
export const SearchResults = obj({
	candidates: arr(suggestion),
	listed: arr(obj({ source: text, title: text, name: text, id: text })),
	failures: arr(obj({ source: text, title: text, reason: failureReason })),
});
export type SearchResults = Static<typeof SearchResults>;
