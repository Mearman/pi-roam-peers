// A kind's server on a test host, with one place for a link and one party of each rank there.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	isChordError,
	type JsonValue,
	type PiRoamPrincipal,
	type Role,
	type ThingKind,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ids, type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { peersPlugin } from "../src/plugin.ts";
import { servePeers } from "../src/server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The plugin's server facet on a test host with a private directory for the restore marks. */
export async function peersServer<K extends ThingKind>(Kind: K): Promise<KindServer<K>> {
	const directory = await mkdtemp(join(tmpdir(), "peers-kind-marks-"));
	const server = defineFacet((host, self) => servePeers(host, self, () => () => directory));
	const kind = await kindServer({ name: peersPlugin.name, root: ROOT, server }, Kind, context).catch(
		async (error: unknown) => {
			await rm(directory, { recursive: true, force: true });
			throw error;
		},
	);
	return {
		...kind,
		async close() {
			try {
				await kind.close();
			} finally {
				await rm(directory, { recursive: true, force: true });
			}
		},
	};
}

/** A person holding `role` at `place` and no other role. */
export async function personAs<K extends ThingKind>(k: KindServer<K>, place: WorkspaceId, role: Role | undefined) {
	const person = await k.things.createPerson(
		{ name: role ?? "outsider", madeBy: { kind: "plugin", plugin: ids.plugin("test.maker") } },
		context,
	);
	const principal = { kind: "person", person, name: role ?? "outsider" } as const;
	if (role !== undefined) await k.role(place, place, { kind: "person", person }, role);
	return principal;
}

/** The session whose agents work in the link's place. */
export const SESSION = ids.session("worker");

/** That session's agents, as its worker calls. */
export const AGENTS = { kind: "worker", session: SESSION } as const satisfies PiRoamPrincipal;

/** The roles a person may hold in the link's place, and `undefined` for an outsider who holds none. */
export const ROLES = ["admin", "editor", "participant", "viewer", undefined] as const;

/** What `principal` gets when making a thing of `Kind` named `name` in `place`: `"made"`, or the refusal's key. */
export function made<K extends ThingKind>(
	k: KindServer<K>,
	Kind: ThingKind,
	principal: PiRoamPrincipal,
	place: WorkspaceId,
	input: JsonValue,
): Promise<string> {
	return k.host
		.root(
			async (ctx) => {
				const workspace = await ctx.get(Workspace, { workspace: place });
				// Make is there once the caller's ticks are: its info is what every caller let in reads.
				await until(workspace.state, () => workspace.info !== undefined, within("the place", ctx));
				if (workspace.makeThing === undefined) return "no make";
				await workspace.makeThing({ kind: Kind.name, name: "Made", input }, ctx);
				return "made";
			},
			context,
			{ principal },
		)
		.catch((error: unknown) => {
			if (!isChordError(error, "forbidden")) throw error;
			// A refusal names its reason last, in brackets; one who is let in nowhere has no reason to be told.
			return /\((\w+)\)$/.exec(error.message)?.[1] ?? "nothing given";
		});
}
