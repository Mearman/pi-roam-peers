import { createHash } from "node:crypto";
import {
	admin,
	arr,
	type Ctx,
	callerKeyOf,
	obj,
	type PersonId,
	type PiRoamPrincipal,
	str,
	ThingId,
	until,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Gives, OwnerAccess, RolePersons, raiseAsServer, Things } from "@earendil-works/pi-roam/v1/server";
import { OutgoingStore } from "./caller/store.ts";
import { peersPlugin } from "./plugin.ts";
import { IncomingStore } from "./receiver/store.ts";

export const OlderRecordsNotice = peersPlugin.job("older-records-notice", {
	version: 1,
	args: obj({ thing: ThingId, place: WorkspaceId }),
	result: obj({}),
});

export const RecordsNotice = peersPlugin.request("records-notice", {
	version: 1,
	title: "Linked Pis records",
	input: obj({ text: str(), links: arr(str()) }),
	answeredBy: { atLeast: admin },
	describe: ({ text, links }) => [text, ...links].join("\n"),
});

type ServerContext = Ctx<PiRoamPrincipal>;

async function peopleAt(workspace: WorkspaceId, ctx: ServerContext): Promise<PersonId[]> {
	const { persons } = await ctx.get(RolePersons, { workspace });
	return until(persons, () => true, ctx);
}

async function ownersAt(workspace: WorkspaceId, ctx: ServerContext): Promise<PersonId[]> {
	const people = await peopleAt(workspace, ctx);
	const flags = await Promise.all(
		people.map(async (person) => {
			const { owner } = await ctx.get(OwnerAccess, { callerKey: callerKeyOf({ kind: "person", person }) });
			return until(owner, () => true, ctx);
		}),
	);
	return people.filter((_person, index) => flags[index]);
}

async function raise(
	workspace: WorkspaceId,
	person: PersonId,
	key: string,
	text: string,
	links: readonly ThingId[],
	ctx: ServerContext,
): Promise<void> {
	const things = await ctx.get(Things, {});
	const names = await Promise.all(links.map(async (thing) => (await things.nameOf({ thing }, ctx)) ?? thing));
	// Pi can refuse a single request addressed to a mix of owners with and without an ordinary role at its place.
	await raiseAsServer(
		things,
		RecordsNotice,
		{
			workspace,
			input: { text, links: names },
			why: "Acknowledge this notice",
			by: { kind: "plugin", plugin: peersPlugin.name },
			key: `${key}:${person}`,
			to: [person],
		},
		ctx,
	);
}

/** Asks every owner to acknowledge one notice. Pi deduplicates each recipient's request on retry. */
export async function askOwners(
	key: string,
	text: string,
	links: readonly ThingId[],
	ctx: ServerContext,
): Promise<void> {
	const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
	const owners = await ownersAt(workspace, ctx);
	await Promise.all(owners.map((person) => raise(workspace, person, key, text, links, ctx)));
}

/** Reports a peer inconsistency to its administrators and sends owners the wider list for review. */
export async function askAboutOlderRecords(
	{ thing, place }: { thing: ThingId; place: WorkspaceId },
	ctx: ServerContext,
): Promise<void> {
	const things = await ctx.get(Things, {});
	const workspace = await things.pi({}, ctx);
	const owners = new Set(await ownersAt(workspace, ctx));
	const key = `gone-back:${thing}`;
	const text = "A Linked Pis link ended because one of the two servers may hold older records.";
	const candidates = (await peopleAt(workspace, ctx)).filter((person) => !owners.has(person));
	for (const person of candidates) {
		const { answers } = await ctx.get(Gives, {
			workspace: place,
			callerKey: callerKeyOf({ kind: "person", person }),
		});
		if ((await until(answers, () => true, ctx))[thing]?.ticks.includes("manage")) {
			await raise(place, person, key, text, [thing], ctx);
		}
	}

	const incoming = await ctx.get(IncomingStore, {});
	const outgoing = await ctx.get(OutgoingStore, {});
	const others = [
		...(await incoming.noticeLinks(ctx)),
		...(await outgoing.all({}, ctx))
			.filter(
				({ progress }) =>
					progress.step === "formed" || progress.step === "confirm-pending" || progress.step === "closing",
			)
			.map(({ thing }) => thing),
	].filter((other) => other !== thing);
	await askOwners(key, `${text} Check whether the other local links need to end too.`, [thing, ...others], ctx);
}

/** The same restored links produce the same notice when an older backup is applied again. */
export function restoreNoticeKey(links: readonly ThingId[]): string {
	return `restored:${createHash("sha256").update(JSON.stringify(links.toSorted())).digest("hex")}`;
}
