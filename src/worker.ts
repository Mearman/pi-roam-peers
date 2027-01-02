// The worker must hold every tool until the server has checked the store, even past Pi's ready timeout.

import { allow, type Context, constant, contribute, defineFacet, deny, until } from "@earendil-works/pi-roam/v1";
import { AgentTools, conversationId } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	SessionHarness,
	switchedTools,
	switchesTools,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { PeerReportReceipt, peerReportSubmissionKey, RestoreGate, TOOL_SWITCHES, ToolsKind } from "./contract.ts";
import { peersPlugin } from "./plugin.ts";
import { PEERS_DESCRIPTION, PEERS_INSTRUCTIONS, peerTools } from "./tools/tools.ts";

function blocked(context: Context): Promise<boolean> {
	return chord(async (ctx) => (await ctx.get(RestoreGate, {})).blocked(ctx), context);
}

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
	contribute(host, peersPlugin.id("restore-tools"), (self) => {
		switchedTools(self, ToolsKind, peerTools());
		switchesTools(self, ToolsKind, {
			description: PEERS_DESCRIPTION,
			instructions: PEERS_INSTRUCTIONS,
			names: TOOL_SWITCHES,
			seed: "Linked Pis",
			scope: "main",
		});
		thingHarness(self, AgentTools, (tools) =>
			tools.some(({ kind }) => kind === ToolsKind.name)
				? {
						ready: async (ctx) => {
							await blocked(ctx);
						},
					}
				: {},
		);
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: peersPlugin.id("restore-gate"),
				hooks: [
					hook(ToolTask, {
						beforeTool: async (_call, _api, ctx) => {
							if (await blocked(ctx)) return { block: "This task's link ended when the server was restored." };
						},
					}),
				],
			}),
		]);
	});
});
