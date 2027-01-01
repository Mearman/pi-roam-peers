// The plugin on a session's worker.

import { allow, constant, contribute, defineFacet, deny, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { SessionHarness, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { PeerReportReceipt, peerReportSubmissionKey, TOOL_SWITCHES, ToolsKind } from "./contract.ts";
import { peersPlugin } from "./plugin.ts";
import { PEERS_DESCRIPTION, PEERS_INSTRUCTIONS, peerTools } from "./tools/tools.ts";

export default defineFacet((host) => {
	host.serve(
		PeerReportReceipt,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			return {
				read: async ({ conversation, requestId }, ctx) => {
					const opened = await until(harness, (value) => value !== undefined, ctx);
					if (opened === undefined || opened.closing) return "unavailable";
					const id = conversationId(conversation);
					const target = await opened.durable.conversation(id, ctx);
					if (target === undefined) return "unavailable";
					const submission = await target.commit(
						(tx) => tx.submissionByRequest(id, peerReportSubmissionKey(requestId)),
						ctx,
					);
					if (submission === undefined) return "missing";
					if (submission.status === "unanswered" && submission.entry === undefined) return "unavailable";
					return "accepted";
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("Only the server can read delivery receipts")),
		},
	);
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
