// A link where it usually lives, in a Project on a real server, and a session inside that Project.

import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { OutgoingKind } from "../src/contract.ts";
import { pluginCopy } from "./plugin-copy.ts";

it("L9: a session's agents may use a link that lives in their Project", async () => {
	const folder = ids.folder(await realpath(await mkdtemp(join(tmpdir(), "pi-roam-peers-project-"))));
	const copy = await pluginCopy();
	const server = await testServer({ plugins: [copy.path] }, context);
	try {
		const { person } = await owner(server, context);
		const by = { kind: "person", person } as const;
		const { session, link } = await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const project = await makeWorkspace(
				things,
				Project,
				{ workspace: pi, name: "Site", input: { folder }, by },
				ctx,
			);
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{ workspace: project.workspace, name: "Errands", input: {}, by },
				ctx,
			);
			const { thing } = await makeThing(
				things,
				OutgoingKind,
				{ name: "The workstation", workspace: project.workspace, input: {}, by },
				ctx,
			);
			return { session: made.workspace, link: thing };
		}, context);
		const granted = await server.host.root(
			async (ctx) => {
				const ref = await ctx.get(OutgoingKind.contract, { workspace: session, thing: link });
				return [...ref.granted].sort();
			},
			context,
			{ principal: { kind: "worker", session: sessionOf(session) } },
		);
		assert.deepEqual(granted, [
			"agentsMayUse",
			"link",
			"moreTasks",
			"read",
			"send",
			"start",
			"stop",
			"stopOwn",
			"taskDetails",
			"tasks",
			"use",
		]);
	} finally {
		await server.close(context);
		await copy.remove();
		await rm(folder, { recursive: true, force: true });
	}
});
