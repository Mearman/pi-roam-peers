import assert from "node:assert/strict";
import { it } from "node:test";
import { openStore, StoreOwnerTables, sqliteBackend } from "@earendil-works/chord";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { newestOutgoingTasks } from "../src/caller/tasks.ts";
import { newestIncomingTasks } from "../src/receiver/tasks.ts";

it("V4: both task lists use their newest-first index without a sort", async () => {
	const db = await openNodeSqliteDatabase(":memory:");
	const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT);
	try {
		const owner = new StoreOwnerTables(store, "task-plans", { label: "task plans" });
		const thing = ids.thing("peer");
		const lists = [newestIncomingTasks({ thing }), newestOutgoingTasks({ thing })];
		const tables = lists.map((list) => ({ list, table: owner.declare(list.table) }));
		await owner.prepare(BACKGROUND_CONTEXT);
		for (const { list, table } of tables) {
			const { sql, params } = table.sql.select(list.condition, list.order, undefined, 10);
			const steps = (await db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)).map(
				({ detail }) => detail,
			);
			assert.ok(
				steps.some((step) => step.includes(`${list.table.name}:by_asked`)),
				steps.join("\n"),
			);
			assert.ok(
				steps.every((step) => !step.includes("TEMP B-TREE")),
				steps.join("\n"),
			);
		}
	} finally {
		await store.close(BACKGROUND_CONTEXT);
	}
});
