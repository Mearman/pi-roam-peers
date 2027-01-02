import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WAIT_MAX_MS } from "../src/core/limits.ts";
import { ANSWERED, CALLER_STOP, DROPPED, INPUT_LOST, observe, REVOKED, taskPair, taskServers } from "./task-pair.ts";

type Pair = Awaited<ReturnType<typeof taskPair>>;

async function prove(name: string, pair: Pair, expected: Parameters<Pair["counts"]>[0]) {
	const { inputs, reports, sessions } = await pair.counts(expected);
	console.log(`W22 ${name} inputs=${inputs} reports=${reports} sessions=${sessions}`);
}

describe("peer tasks recover between two Pi Roam processes", () => {
	let servers: Awaited<ReturnType<typeof taskServers>>;
	let cleanup: (() => Promise<void>) | undefined;

	before(async () => {
		servers = await taskServers((stop) => {
			cleanup = stop;
		});
	});
	after(async () => cleanup?.());

	it("T8, T13: the receiver dies with its answer held", async (t) => {
		const pair = await taskPair(t, servers, "Receiver killed");
		const { task } = await pair.start("pending answer HOLD:receiverKilled");
		await pair.running("HOLD:receiverKilled");
		await pair.callerTask(task, "running");
		const [remote] = await pair.receiverSessions();
		assert.ok(remote);

		await servers.receiver.kill9();
		servers.model.release("receiverKilled");

		await pair.callerTask(task, "answered");
		await pair.waitForReport(task, "HOLD:receiverKilled");
		await prove("receiver killed", pair, [{ task, inputs: 1, reports: [ANSWERED], session: remote.session }]);
	});

	it("T8, T13: the caller dies after its tool result and again during receiver work", async (t) => {
		const pair = await taskPair(t, servers, "Caller killed twice");
		servers.network.cut();
		const { task, state } = await pair.start("pending answer HOLD:callerKilled", "HOLD-RESULT:callerToolResult");
		assert.equal(state, "waiting");
		await servers.caller.kill9();
		assert.equal(await pair.incomingTask(task), undefined);
		servers.network.mend();
		await pair.running("HOLD:callerKilled");
		await pair.callerTask(task, "running");
		const [remote] = await pair.receiverSessions();
		assert.ok(remote);

		await servers.caller.kill9();
		servers.model.release("callerToolResult");
		servers.model.release("callerKilled");

		await pair.callerTask(task, "answered");
		await pair.waitForReport(task, "HOLD:callerKilled");
		await prove("caller killed twice", pair, [{ task, inputs: 1, reports: [ANSWERED], session: remote.session }]);
	});

	it("Q3, T8: three lost start answers leave one receiver input", async (t) => {
		const pair = await taskPair(t, servers, "Three lost start answers");
		// The deliberately long input lets the proxy distinguish the start from the short report reads by request size.
		const start = (bytes: number) => bytes > 1_024;
		const sent = servers.network.seen().length;
		const release = servers.network.hold((bytes) => !start(bytes));
		servers.network.dropAnswers(3, start);
		let task: string;
		let session: Awaited<ReturnType<Pair["receiverSessions"]>>[number];
		try {
			({ task } = await pair.start(`${"start payload ".repeat(128)}HOLD:lostStart`));
			await pair.running("HOLD:lostStart");
			const [remote] = await pair.receiverSessions();
			assert.ok(remote);
			session = remote;
			await observe(
				"three start answers lost after the receiver replied",
				() =>
					servers.network
						.seen()
						.slice(sent)
						.filter(({ dropped }) => dropped),
				(dropped) => dropped.length === 3 && dropped.every(({ status }) => status === 200),
			);
			assert.equal((await pair.incomingTask(task))?.state, "working");
			await pair.callerTask(task, "waiting");
		} finally {
			release();
		}
		servers.model.release("lostStart");
		await pair.callerTask(task, "answered");
		await pair.waitForReport(task, "HOLD:lostStart");
		await prove("three lost start answers", pair, [
			{ task, inputs: 1, reports: [ANSWERED], session: session.session },
		]);
	});

	it("T13: a cut longer than a report wait keeps the old report and recovers the new one", async (t) => {
		const pair = await taskPair(t, servers, "Long cut");
		const { task } = await pair.start("answer before the cut");
		await pair.callerTask(task, "answered");
		await pair.waitForReport(task, "before the cut");
		const [remote] = await pair.receiverSessions();
		assert.ok(remote);
		await pair.send(task, "answer across cut HOLD:longCut");
		await pair.running("HOLD:longCut");
		await pair.callerTask(task, "running");

		const passed = servers.network.seen().length;
		servers.network.cut();
		try {
			servers.model.release("longCut");
			await sleep(WAIT_MAX_MS);
			assert.equal((await pair.incomingTask(task))?.state, "answered");
			assert.deepEqual(
				(await pair.reports()).map(({ status }) => status),
				[ANSWERED],
			);
			assert.equal(servers.network.seen().length, passed);
		} finally {
			servers.network.mend();
		}

		await pair.callerTask(task, "answered");
		await pair.waitForReport(task, "HOLD:longCut");
		await prove("long cut", pair, [{ task, inputs: 2, reports: [ANSWERED, ANSWERED], session: remote.session }]);
	});

	it("T18, T20: a stop wins before an undelivered start", async (t) => {
		const pair = await taskPair(t, servers, "Stop before start");
		const passed = servers.network.seen().length;
		servers.network.cut();
		let task: string;
		try {
			({ task } = await pair.start("this input must never run"));
			assert.deepEqual(await pair.stop(task), { task, state: "stopping" });
			await pair.callerTask(task, "stopping");
			assert.deepEqual(await pair.reports(), []);
			assert.equal(await pair.incomingTask(task), undefined);
			assert.equal(servers.network.seen().length, passed);
		} finally {
			servers.network.mend();
		}

		await pair.callerTask(task, "stopped");
		await pair.waitForReport(task, CALLER_STOP);
		assert.equal(
			servers.model
				.requests()
				.some(({ said }) => said.startsWith("<handed-over>") && said.includes("this input must never run")),
			false,
		);
		await prove("stop before start", pair, [{ task, inputs: 0, reports: [DROPPED, CALLER_STOP] }]);
	});

	it("T13, T20: an answer already in transit is delivered before the stop", async (t) => {
		const pair = await taskPair(t, servers, "Stop after answer");
		const offset = servers.network.seen().length;
		const { task } = await pair.start("answer on its way HOLD:answerInTransit");
		await pair.running("HOLD:answerInTransit");
		await pair.callerTask(task, "running");
		const [remote] = await pair.receiverSessions();
		assert.ok(remote);

		const reads = await observe(
			"an open report read after the start and accepted report have been answered",
			() => servers.network.seen().slice(offset),
			(entries) =>
				entries.filter(({ status }) => status === 200).length >= 2 && entries.at(-1)?.status === undefined,
		);
		const poll = offset + reads.length - 1;
		const release = servers.network.holdAnswer(poll);
		try {
			servers.model.release("answerInTransit");
			await observe(
				"the receiver records the answer",
				() => pair.incomingTask(task),
				(row) => row?.state === "answered",
			);
			await observe(
				"the proxy holds an answer",
				() => servers.network.seen()[poll],
				(entry) => entry?.answerHeld === true,
			);
			assert.deepEqual(await pair.reports(), []);
			assert.deepEqual(await pair.stop(task), { task, state: "stopping" });
			await observe(
				"the receiver stops while its answer is held",
				() => pair.incomingTask(task),
				(row) => row?.state === "stopped",
			);
			await pair.callerTask(task, "stopping");
		} finally {
			release();
		}

		await pair.callerTask(task, "stopped");
		await pair.waitForReport(task, CALLER_STOP);
		await prove("stop after answer", pair, [
			{ task, inputs: 1, reports: [ANSWERED, CALLER_STOP], session: remote.session },
		]);
	});

	it("L7: revoking the link stops running work and tells the caller it is lost", async (t) => {
		const pair = await taskPair(t, servers, "Revoked during work");
		const { task } = await pair.start("revoke while busy HOLD:revoked");
		await pair.running("HOLD:revoked");
		await pair.callerTask(task, "running");
		await pair.revoke();

		await pair.callerTask(task, "lost");
		assert.equal((await pair.callerLink()).state, "revoked");
		await observe("the revoked session comes to rest", pair.receiverSessions, (rows) =>
			rows.some(
				({ presence }) =>
					presence.kind === "present" && presence.summary?.run === "stopped" && presence.summary.busy === 0,
			),
		);
		await pair.waitForReport(task, REVOKED);
		await prove("revoke during work", pair, [{ task, inputs: 1, reports: [INPUT_LOST, REVOKED] }]);
	});

	it("T8, T13: both servers die with two tasks running", async (t) => {
		const pair = await taskPair(t, servers, "Both killed");
		const first = await pair.start("first pending HOLD:bothFirst");
		const second = await pair.start("second pending HOLD:bothSecond");
		await pair.running("HOLD:bothFirst");
		await pair.running("HOLD:bothSecond");
		await pair.callerTask(first.task, "running");
		await pair.callerTask(second.task, "running");
		const before = (await pair.receiverSessions()).map(({ session }) => session).sort();
		assert.equal(before.length, 2);

		await Promise.all([servers.caller.kill9(), servers.receiver.kill9()]);
		servers.model.release("bothFirst");
		servers.model.release("bothSecond");

		await pair.callerTask(first.task, "answered");
		await pair.callerTask(second.task, "answered");
		await pair.waitForReport(first.task, "HOLD:bothFirst");
		await pair.waitForReport(second.task, "HOLD:bothSecond");
		assert.deepEqual((await pair.receiverSessions()).map(({ session }) => session).sort(), before);
		await prove("both killed with two tasks", pair, [
			{ task: first.task, inputs: 1, reports: [ANSWERED] },
			{ task: second.task, inputs: 1, reports: [ANSWERED] },
		]);
	});
});
