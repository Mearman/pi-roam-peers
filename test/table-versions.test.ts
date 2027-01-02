import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet, method, plugin } from "@earendil-works/pi-roam/v1";
import { ids, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS } from "../src/core/limits.ts";
import { definitions } from "./table-definitions.ts";

async function loadDefinitions(): Promise<void> {
	const root = new URL("../", import.meta.url).href;
	const probe = new URL("./table-definitions.ts", import.meta.url).href;
	// Capture definitions through Pi's public factories, including private tables and intermediate evolutions.
	const hooks = registerHooks({
		resolve(specifier, context, next) {
			const parent = context.parentURL;
			if (
				specifier === "@earendil-works/pi-roam/v1" &&
				parent?.startsWith(root) &&
				!parent.startsWith(`${root}test/`) &&
				!parent.startsWith(`${root}node_modules/`)
			) {
				return next(probe, context);
			}
			return next(specifier, context);
		},
	});
	try {
		await import("../src/server.ts");
		await import("../src/worker.ts");
	} finally {
		hooks.deregister();
	}
}

await loadDefinitions();

it("R1: records the definition of every peer table at every version", (t) => {
	for (const [key, definition] of definitions) {
		assert.ok(definition.version === 1 || definition.evolution !== undefined, `${key} needs an evolution step`);
	}
	t.assert.snapshot(Object.fromEntries([...definitions].sort().map(([key, table]) => [key, table.fingerprint])));
});

const peers = plugin("mearman.peers");
const incoming = peers.local("incoming-store", { version: 1, params: {}, members: { seed: method() } });
const outgoing = peers.local("outgoing-store", { version: 1, params: {}, members: { seed: method() } });
const outgoingThing = ids.thing("outgoing");
const incomingThing = ids.thing("incoming");
const place = ids.workspace("place");
const session = ids.session("session");
const task = "00000000-0000-4000-8000-000000000001";
const reportId = "00000000-0000-4000-8000-000000000002";
const asker = "Caller";
const firstInputText = "First input";
const progress = {
	step: "abandoned",
	terms: {
		claimedName: "Receiver",
		addresses: ["https://receiver.example"],
		limits: DEFAULT_LIMITS,
		lifeDays: DEFAULT_LIFE_DAYS,
	},
};
const outgoingLink = { thing: outgoingThing, place, agentsMayUse: true, progress, after: { number: 1, id: reportId } };
const incomingExpiry = Date.now() + DEFAULT_LIFE_DAYS * 24 * 60 * 60 * 1000;
const incomingLink = {
	id: "AAAAAAAAAAAAAAAAAAAAAA",
	key: "receiver-key",
	version: 1,
	person: ids.person("offerer"),
	claimedName: asker,
	expiresAt: incomingExpiry,
	revision: 1,
	expired: false,
	callerTold: false,
	lastAskedAt: 1,
};
const report = { kind: "accepted", id: reportId, number: 1, task, at: 1 };
const incomingTask = { thing: incomingThing, task };
const outgoingTask = { thing: outgoingThing, task };

type Rows = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

// One row per table as of 55d6214. The keys select the historical definitions checked by the snapshot.
const incomingRows: Rows = {
	"incoming-links@1": {
		thing: incomingThing,
		place,
		offerId: "",
		linkId: incomingLink.id,
		deadline: Number.MAX_SAFE_INTEGER,
		limits: DEFAULT_LIMITS,
		lifeDays: DEFAULT_LIFE_DAYS,
		link: incomingLink,
	},
	"incoming-tallies@1": { thing: incomingThing, ids: 1, unfinished: 0, reports: 1 },
	"incoming-tasks@3": {
		...incomingTask,
		metadata: { kind: "stopped-before-start", state: "stopped", id: task },
		delivery: { generation: 0, held: [] },
		askedAt: 1,
	},
	"incoming-inputs@2": {
		...incomingTask,
		position: 0,
		id: task,
		input: { phase: "dropped", id: task, text: firstInputText, digest: "digest" },
	},
	"incoming-reports@1": { thing: incomingThing, number: 1, id: reportId, report },
	"receiver-history@1": { key: "first-task", firstTaskAt: 1 },
	"chain-origins@1": { session, ...incomingTask, at: 1, crossed: 1, ended: true },
	"chain-reach@1": { session, roots: [session], unknown: false },
};
const outgoingRows = {
	"outgoing-links@2": outgoingLink,
	"outgoing-tasks@2": {
		...outgoingTask,
		askedAt: 1,
		attempts: 1,
		record: { id: task, asker, confirmed: true, startSent: true, state: "answered" },
	},
	"outgoing-inputs@2": {
		...outgoingTask,
		position: 0,
		record: {
			id: task,
			asker,
			request: { op: "start", task, text: "First input", asker, crossed: 1 },
			phase: "ended",
			outcome: { kind: "dropped" },
		},
	},
	"outgoing-reports@1": { thing: outgoingThing, number: 1, id: reportId, delivered: true, record: report },
	"outgoing-notices@3": { thing: outgoingThing, id: reportId, delivered: true, record: { task }, position: 1 },
	"outgoing-notice-queue@1": { id: "delivery", last: 1 },
	"chain-transcripts@1": { session, positions: [{ conversation: ids.conversation("1"), upTo: 1 }], inputs: [] },
	"chain-handed-on@1": { ...outgoingTask, parent: session, left: false },
} satisfies Rows;

function oldStores(callerRows: Rows = outgoingRows) {
	return defineFacet((host) => {
		function serve(store: typeof incoming | typeof outgoing, rows: Rows): void {
			host.serve(store, (_params, self) => {
				const tables = Object.entries(rows).map(([key, row]) => {
					const definition = definitions.get(`mearman.peers.${key}`);
					assert.ok(definition, `Missing historical definition for ${key}`);
					return { table: self.table(definition), row };
				});
				return {
					seed: (ctx) =>
						self.tx((tx) => {
							for (const { table, row } of tables) tx.put(table, row);
							return null;
						}, ctx),
				};
			});
		}
		serve(incoming, incomingRows);
		serve(outgoing, callerRows);
	});
}

function storedRows(dataDir: string) {
	using db = new DatabaseSync(join(dataDir, "server", "store.sqlite"), { readOnly: true });
	const entries = [
		[incoming.name, incomingRows],
		[outgoing.name, outgoingRows],
	] as const;
	return Object.fromEntries(
		entries.flatMap(([owner, rows]) =>
			Object.keys(rows).map((key) => {
				const name = `${owner}:mearman.peers.${key.split("@")[0]}`;
				const recorded = db.prepare(`SELECT * FROM "${name}"`).all();
				assert.equal(recorded.length, 1, name);
				return [name, recorded];
			}),
		),
	);
}

it("R1: restarts on the current plugin and keeps rows from every pre-restore table", async (t) => {
	const { pluginCopy, waitForReceiver } = await import("./plugin-copy.ts");
	const { OutgoingStore } = await import("../src/caller/store.ts");
	const copy = await pluginCopy();
	let older: TestServer | undefined;
	let current: TestServer | undefined;
	t.after(async () => {
		try {
			await current?.close(context);
		} finally {
			try {
				await older?.close(context);
			} finally {
				await copy.remove();
			}
		}
	});
	older = await testServer({ facets: [{ name: "mearman.peers", facet: oldStores() }] }, context);
	await older.host.root(async (ctx) => {
		await (await ctx.get(incoming, {})).seed(ctx);
		await (await ctx.get(outgoing, {})).seed(ctx);
	}, context);
	assert.deepEqual(older.errors, []);
	await older.stop(context);
	const before = storedRows(older.dataDir);

	current = await testServer({ dataDir: older.dataDir, plugins: [copy.path] }, context);
	await waitForReceiver(current, context);
	await current.host.root(async (ctx) => {
		const store = await ctx.get(OutgoingStore, {});
		assert.deepEqual(await store.read({ thing: outgoingThing }, ctx), outgoingLink);
	}, context);
	assert.deepEqual(current.errors, []);
	await current.stop(context);
	const legacyLink = before[`${incoming.name}:mearman.peers.incoming-links`]?.[0];
	assert.ok(legacyLink);
	assert.equal(legacyLink.$v, 1);
	assert.equal(legacyLink.deadline, Number.MAX_SAFE_INTEGER);
	legacyLink.$v = 2;
	legacyLink.deadline = incomingExpiry;
	legacyLink.expiryRevision = null;

	const inputTable = `${incoming.name}:mearman.peers.incoming-inputs`;
	const { [inputTable]: _oldInputs, ...beforeOtherTables } = before;
	const { [inputTable]: migratedInputs, ...afterOtherTables } = storedRows(current.dataDir);
	assert.deepEqual(afterOtherTables, beforeOtherTables);
	assert.deepEqual(
		migratedInputs?.map(({ thing, task, position, id, legacy, toMove }) => ({
			thing,
			task,
			position,
			id,
			legacy,
			toMove,
		})),
		[{ ...incomingTask, position: 0, id: task, legacy: null, toMove: 0 }],
	);

	using db = new DatabaseSync(join(current.dataDir, "server", "store.sqlite"), { readOnly: true });
	const bodyTable = `${incoming.name}:mearman.peers.incoming-input-bodies`;
	const bodies = db.prepare(`SELECT thing, task, position, text FROM "${bodyTable}"`).all();
	assert.deepEqual(
		bodies.map((row) => ({ ...row })),
		[{ ...incomingTask, position: 0, text: firstInputText }],
	);
});

it("R1: ordering old notices advances the mark once", async (t) => {
	const { OutgoingStore, serveOutgoingStore } = await import("../src/caller/store.ts");
	const { MARK_FILES, readMark } = await import("../src/receiver/mark.ts");
	const id = `input:${task}:${task}`;
	const legacy = oldStores({
		"outgoing-inputs@2": outgoingRows["outgoing-inputs@2"],
		"outgoing-notices@2": {
			thing: outgoingThing,
			id,
			delivered: false,
			record: { kind: "input", id, task, asker, input: task, outcome: { kind: "dropped" } },
		},
	});
	const older = await testServer({ facets: [{ name: "mearman.peers", facet: legacy }] }, context);
	t.after(() => older.close(context));
	await older.host.root(async (ctx) => (await ctx.get(outgoing, {})).seed(ctx), context);
	await older.stop(context);

	const ready = Promise.withResolvers<void>();
	const storeOnly = defineFacet((host) => {
		serveOutgoingStore(
			host,
			async () => {},
			async () => {},
			ready.promise,
		);
	});
	const current = await testServer(
		{ dataDir: older.dataDir, facets: [{ name: "mearman.peers", facet: storeOnly }] },
		context,
	);
	t.after(() => current.close(context));
	const path = join(current.dataDir, MARK_FILES.outgoing);
	await current.host.root(async (ctx) => {
		const store = await ctx.get(OutgoingStore, {});
		const check = await store.checkRestore({ dataDir: current.dataDir }, ctx);
		await store.recordRestore({ id: check.restored ? randomUUID() : undefined }, ctx);
		await store.flushRestore(ctx);
		ready.resolve();
		const previous = await readMark(path);
		assert.ok(previous);

		assert.equal((await store.nextNotice(ctx))?.id, id);
		const ordered = { ...previous, count: previous.count + 1 };
		assert.deepEqual(await readMark(path), ordered);
		assert.equal((await store.nextNotice(ctx))?.id, id);
		assert.deepEqual(await readMark(path), ordered);
	}, context);
});
