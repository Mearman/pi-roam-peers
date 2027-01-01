import { bool, forbidden, invalid, obj, type Static, str, type Tx } from "@earendil-works/pi-roam/v1";
import type { callerOfPrincipal } from "@earendil-works/pi-roam/v1/server";
import { compile } from "@earendil-works/pi-schema";
import type { Asked } from "../contract.ts";
import { startTask, step } from "../core/caller-task.ts";
import { NameSchema, TEXT_MAX_BYTES } from "../core/limits.ts";
import { sizeOf } from "../core/wire.ts";
import type { Permission } from "./chain.ts";
import type { LinkRecord } from "./store.ts";
import type { TaskRequest, TaskTables } from "./tasks.ts";

export const Actor = obj({ key: str(), agent: bool(), use: bool(), manage: bool() });
export type Actor = Static<typeof Actor>;
type Caller = ReturnType<typeof callerOfPrincipal>;
const name = compile(NameSchema);

export function actor(caller: Caller, granted: ReadonlySet<string>): Actor {
	switch (caller.kind) {
		case "agent":
			return { key: `session:${caller.session}`, agent: true, use: granted.has("use"), manage: false };
		case "person":
			return {
				key: `person:${caller.person}`,
				agent: false,
				use: granted.has("use"),
				manage: granted.has("manage"),
			};
		case "server":
			return { key: "server", agent: false, use: granted.has("use"), manage: granted.has("manage") };
	}
}

type Principal = Parameters<typeof callerOfPrincipal>[0];

/** The name claimed to the receiver. The server keeps the actual asker separately. */
export function claimedAsker(principal: Principal | undefined): string {
	if (principal?.kind === "person") return name.check(principal.name) ? principal.name : "Person";
	return principal?.kind === "worker" ? "Session's agents" : "Server";
}

/** Checks and records one ask. A new agent ask with no decision yet returns undefined without recording it. */
export async function recordAsk(
	tx: Tx,
	tables: TaskTables,
	link: LinkRecord,
	request: TaskRequest,
	actor: Actor,
	now: number,
	check: () => Permission | undefined,
	onward: (parent: NonNullable<Permission["parent"]>) => void,
): Promise<Asked | undefined> {
	const found = await tables.read(tx, link.thing, request.task);
	const ownTask = actor.agent && found?.record.asker === actor.key;
	if (request.op === "stop") {
		if (!ownTask && !actor.manage && (!actor.use || actor.agent))
			throw forbidden("This task cannot be stopped by you.");
	} else {
		if (!actor.use || (actor.agent && !link.agentsMayUse)) throw forbidden("Use of this link is disabled.");
		if (sizeOf(request.text) > TEXT_MAX_BYTES) throw invalid("args", "The text is too long to send over the link.");
	}
	if (request.op === "start") {
		if (found !== undefined) {
			if (found.record.asker !== actor.key) throw forbidden("This task belongs to another asker.");
			return { task: found.task, state: found.record.state };
		}
		const permission = check();
		if (permission === undefined) return undefined;
		const { crossed, parent } = permission;
		const task = startTask({ ...request, crossed }, actor.key);
		if (parent !== undefined) onward(parent);
		tables.save(tx, { thing: link.thing, task: task.id, askedAt: now, attempts: 0 }, task, now);
		return { task: task.id, state: task.state };
	}
	if (found === undefined) throw invalid("args", "This link has no such task.");
	if (actor.agent && !ownTask) throw forbidden("This task belongs to another session.");
	const previous = found.record;
	if (request.op === "input" && !previous.inputs.some((input) => input.id === request.input)) {
		if (previous.stop !== undefined || found.endedAt !== undefined) {
			throw invalid("args", "A task that is ending cannot take a new input.");
		}
		if (check() === undefined) return undefined;
	}
	const change = step(
		previous,
		request.op === "input"
			? { kind: "input-asked", request, asker: actor.key }
			: { kind: "stop-asked", id: request.task, asker: actor.key },
		now,
	);
	if (change.task !== previous) tables.save(tx, found, change.task, now, previous);
	return { task: found.task, state: change.task.state };
}
