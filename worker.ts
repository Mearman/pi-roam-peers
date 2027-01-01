import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { TOOL_SWITCHES, ToolsKind } from "./contract.ts";
import { peersPlugin } from "./plugin.ts";
import { PEERS_DESCRIPTION, PEERS_INSTRUCTIONS, peerTools } from "./tools/tools.ts";

export default defineFacet((host) => {
	contribute(host, peersPlugin.id("agent"), (part) => {
		switchedTools(part, ToolsKind, peerTools());
		switchesTools(part, ToolsKind, {
			description: PEERS_DESCRIPTION,
			instructions: PEERS_INSTRUCTIONS,
			names: TOOL_SWITCHES,
			seed: "Linked Pis",
			scope: "main",
		});
	});
});
