import assert from "node:assert/strict";
import {
	evolveTable as evolve,
	plugin as makePlugin,
	type Plugin,
	type TableDefinition,
} from "@earendil-works/pi-roam/v1";

export * from "@earendil-works/pi-roam/v1";

export const definitions = new Map<string, TableDefinition>();

function record(definition: TableDefinition): TableDefinition {
	const key = `${definition.name}@${definition.version}`;
	assert.ok(!definitions.has(key), `Duplicate definition for ${key}`);
	definitions.set(key, definition);
	return definition;
}

export const evolveTable = new Proxy(evolve, {
	apply(target, receiver, args) {
		const definition: TableDefinition = Reflect.apply(target, receiver, args);
		return record(definition);
	},
});

export const plugin = new Proxy(makePlugin, {
	apply(target, receiver, args) {
		const result: Plugin<string> = Reflect.apply(target, receiver, args);
		result.table = new Proxy(result.table, {
			apply(table, owner, options) {
				const definition: TableDefinition = Reflect.apply(table, owner, options);
				return record(definition);
			},
		});
		return result;
	},
});
