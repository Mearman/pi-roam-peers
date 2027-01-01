import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ANSWERED, CALLER_STOP, CUT_SHORT, observe, RECEIVER_STOP, taskPair, taskServers } from "./task-pair.ts";

const REPORT_MS = 5_000;

describe("agents hand work over between two Pi Roam servers", () => {
	let servers: Awaited<ReturnType<typeof taskServers>>;
	let cleanup: (() => Promise<void>) | undefined;

	before(async () => {
		servers = await taskServers((stop) => {
			cleanup = stop;
		});
	});
	after(async () => cleanup?.());

	it("T1, T4, T14: one session answers a start and then a queued follow-up", async (t) => {
		const pair = await taskPair(t, servers, "Follow-up");
		const { task, state } = await pair.start("initial HOLD:initial");
		assert.equal(state, "waiting");
		await pair.running("HOLD:initial");
		await pair.callerTask(task, "running");
		const [remote] = await pair.receiverSessions();
		assert.ok(remote);
		assert.equal((await pair.send(task, "second HOLD:second")).task, task);
		assert.equal(
			servers.model.requests().some(({ said }) => said.startsWith("<handed-over>") && said.includes("HOLD:second")),
			false,
		);

		await observe(
			"an outstanding report request",
			() => servers.network.seen(),
			(requests) => requests.some(({ status }) => status === undefined),
		);
		servers.model.release("initial");
		await observe(
			"the first answer reaches the caller",
			() => pair.callerFirstInput(task),
			(first) => first?.state === "answered",
			REPORT_MS,
		);
		await pair.running("HOLD:second");
		assert.equal((await pair.receiverSessions())[0]?.session, remote.session);

		servers.model.release("second");
		await pair.callerTask(task, "answered");
		await pair.waitForReport(task, "HOLD:second");
		await pair.counts([{ task, inputs: 2, reports: [ANSWERED, ANSWERED], session: remote.session }]);
		assert.deepEqual(
			(await pair.reports()).map(({ text }) => text?.match(/HOLD:\w+/)?.[0]),
			["HOLD:initial", "HOLD:second"],
		);
	});

	it("T20: the caller's stop stays unconfirmed until the receiver comes to rest", async (t) => {
		const pair = await taskPair(t, servers, "Caller stop");
		const { task } = await pair.start("stop me HOLD:callerStop");
		await pair.running("HOLD:callerStop");
		await pair.callerTask(task, "running");
		servers.network.cut();
		try {
			assert.deepEqual(await pair.stop(task), { task, state: "stopping" });
			await pair.callerTask(task, "stopping");
			assert.equal((await pair.incomingTask(task))?.state, "working");
			assert.deepEqual(await pair.reports(), []);
		} finally {
			servers.network.mend();
		}

		await pair.callerTask(task, "stopped");
		const [remote] = await pair.receiverSessions();
		assert.ok(remote?.presence.kind === "present" && remote.presence.summary);
		assert.equal(remote.presence.summary.busy, 0);
		assert.equal(remote.presence.summary.run, "stopped");
		await pair.waitForReport(task, CALLER_STOP);
		await pair.counts([{ task, inputs: 1, reports: [CUT_SHORT, CALLER_STOP] }]);
	});

	it("T20, T21: a person stops the receiver's session and the asking agent hears", async (t) => {
		const pair = await taskPair(t, servers, "Person stops");
		const { task } = await pair.start("stop me here HOLD:personStop");
		await pair.running("HOLD:personStop");
		const [remote] = await pair.receiverSessions();
		assert.ok(remote);
		await pair.personStops(remote.session);

		await pair.callerTask(task, "stopped");
		await pair.waitForReport(task, RECEIVER_STOP);
		await pair.counts([{ task, inputs: 1, reports: [CUT_SHORT, RECEIVER_STOP], session: remote.session }]);
	});

	it("T1, T3: a fourth task waits for a slot", async (t) => {
		const pair = await taskPair(t, servers, "Three slots");
		const first = [];
		const markers = ["slotOne", "slotTwo", "slotThree", "slotFour"];
		for (const marker of markers.slice(0, 3)) {
			const { task } = await pair.start(`hold HOLD:${marker}`);
			await pair.running(`HOLD:${marker}`);
			await pair.callerTask(task, "running");
			first.push(task);
		}
		const sent = servers.network.seen().length;
		const fourth = await pair.start("wait HOLD:slotFour");
		await observe(
			"receiver replies to the fourth start",
			() => servers.network.seen().slice(sent),
			(entries) => entries.some(({ status }) => status === 200),
		);
		await pair.callerTask(fourth.task, "waiting");
		assert.equal(await pair.incomingTask(fourth.task), undefined);
		assert.equal((await pair.receiverSessions()).length, 3);

		servers.model.release("slotOne");
		await pair.running("HOLD:slotFour");
		for (const marker of markers.slice(1)) servers.model.release(marker);
		const tasks = [...first, fourth.task];
		for (const task of tasks) await pair.callerTask(task, "answered");
		await pair.counts(tasks.map((task) => ({ task, inputs: 1, reports: [ANSWERED] })));
	});
});
