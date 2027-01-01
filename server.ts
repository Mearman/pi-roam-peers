// The plugin on the server: its three kinds.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveOutgoingKind } from "./caller/outgoing-kind.ts";
import { serveIncomingKind } from "./receiver/incoming-kind.ts";
import { serveToolsKind } from "./tools/kind.ts";

export default defineFacet((host) => {
	serveIncomingKind(host);
	serveOutgoingKind(host);
	serveToolsKind(host);
});
