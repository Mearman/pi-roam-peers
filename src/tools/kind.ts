// The agents' tool switches on the server facet.

import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { TOOL_SWITCHES, ToolsKind } from "../contract.ts";
import { peersPlugin } from "../plugin.ts";
import { servePeerToolReads } from "./read.ts";

/** Each tools thing's switches off: every switch on until written. */
const Switches = peersPlugin.thingValue(ToolsKind, "switches", switchesValue(TOOL_SWITCHES));

/** Registers the tools kind on `host`. */
export function serveToolsKind(host: FacetHost<PiRoamPrincipal>): void {
	serveToolSwitches(host, ToolsKind, TOOL_SWITCHES, Switches);
	servePeerToolReads(host);
}
