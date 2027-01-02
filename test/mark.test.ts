import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { MarkFile, readMark, restored } from "../src/receiver/mark.ts";

it("R1: compares the store identity and count with the independent mark", () => {
	const older = { name: "same store", count: 1 };
	const newer = { ...older, count: 2 };
	assert.equal(restored(undefined, undefined), false);
	assert.equal(restored(older, older), false);
	assert.equal(restored(newer, older), false);
	assert.equal(restored(older, newer), true);
	assert.equal(restored(older, { name: "another store", count: 1 }), true);
	assert.equal(restored(older, undefined), true);
	assert.equal(restored(undefined, older), true);
});

it("R1: joins overlapping writes, settles every committed count and keeps a private file", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "peers-mark-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, "mearman.peers.mark");
	const writer = new MarkFile(file);
	assert.equal(await readMark(file), undefined);
	const writes = Array.from({ length: 100 }, (_, index) => ({ name: "store", count: index + 1 }));
	await Promise.all(
		writes.map(async (mark) => {
			await writer.settled(mark);
			const written = await readMark(file);
			assert.ok(written !== undefined && written.count >= mark.count);
		}),
	);
	assert.deepEqual(await readMark(file), writes.at(-1));
	assert.equal((await stat(file)).mode & 0o777, 0o600);
	assert.equal(writer.writes, 2);
});

it("R1: reports a failed mark flush and writes the latest count when retried", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "peers-mark-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const parent = join(dir, "marks");
	const file = join(parent, "incoming.mark");
	const writer = new MarkFile(file);

	await assert.rejects(writer.settled({ name: "store", count: 1 }), { code: "ENOENT" });
	await mkdir(parent);
	const latest = { name: "store", count: 2 };
	await writer.settled(latest);
	assert.deepEqual(await readMark(file), latest);
});
