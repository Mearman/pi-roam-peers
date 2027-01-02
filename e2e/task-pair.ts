import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	agentTool,
	type Ctx,
	type KindName,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { drawnInput } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DEFAULT_LIMITS, IncomingKind, OutgoingKind, type OutgoingTaskState, ToolsKind } from "../src/contract.ts";
import { peersPlugin } from "../src/plugin.ts";
import { type ScriptedModel, scriptedModel } from "./model.ts";
import { asOwner } from "./owner.ts";
import { proxy } from "./proxy.ts";
import { type PiServer, startServer } from "./server.ts";

const TRANSITION_MS = 60_000;
const POLL_MS = 100;
const HANDED_OVER = peersPlugin.entry("handed-over").kind;
const PEER_REPORT = peersPlugin.entry("peer-report").kind;

/** Reads fresh state until it meets the condition, with the last observation in a timeout. */
export async function observe<T>(
	what: string,
	read: () => T | Promise<T>,
	done: (value: T) => boolean,
	timeout = TRANSITION_MS,
): Promise<T> {
	const deadline = Date.now() + timeout;
	for (;;) {
		const value = await read();
		if (done(value)) return value;
		assert.ok(Date.now() < deadline, `${what}: last observation ${JSON.stringify(value)}`);
		await sleep(POLL_MS);
	}
}

async function makeWorkspace(server: PiServer, parent: WorkspaceId, kind: KindName, name: string, input: object) {
	return asOwner(server, async (ctx) => {
		const { makeWorkspace } = await ctx.get(Workspace, { workspace: parent });
		assert.ok(makeWorkspace);
		return (await makeWorkspace({ kind, name, input }, ctx)).workspace;
	});
}

async function makeLink(
	ctx: Ctx<PiRoamPrincipal>,
	workspace: WorkspaceId,
	kind: KindName,
	name: string,
	input: object,
) {
	const { makeThing } = await ctx.get(Workspace, { workspace });
	assert.ok(makeThing);
	return (await makeThing({ kind, name, input }, ctx)).thing;
}

async function conversation(ctx: Ctx<PiRoamPrincipal>, session: SessionId) {
	return ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
}

async function drawnEntries(server: PiServer, session: SessionId, kind: string) {
	return asOwner(server, async (ctx) => {
		const { entries } = await conversation(ctx, session);
		assert.ok(entries);
		const { items } = await entries({ limit: 100, order: "ascending" }, ctx);
		return items.flatMap((entry) => {
			assert.ok(typeof entry === "object" && entry !== null && "kind" in entry && typeof entry.kind === "string");
			if (entry.kind !== kind) return [];
			const drawn = drawnInput({ kind: entry.kind, data: "data" in entry ? entry.data : undefined });
			assert.ok(drawn?.author.kind === "plugin" && drawn.author.plugin === peersPlugin.name);
			return [drawn.data];
		});
	});
}

function sessions(server: PiServer, workspace: WorkspaceId) {
	return asOwner(server, async (ctx) => {
		const place = await ctx.get(Workspace, { workspace });
		const { rows } = await until(
			place.children,
			() => true,
			withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx),
		);
		return rows
			.filter(({ kind }) => kind === SessionWorkspace.name)
			.map(({ workspace, name, presence }) => ({ session: sessionOf(workspace), name, presence }));
	});
}

async function readReports(server: PiServer, session: SessionId) {
	return (await drawnEntries(server, session, PEER_REPORT)).map((entry) => {
		assert.ok(typeof entry === "object" && entry !== null && "task" in entry && typeof entry.task === "string");
		assert.ok("status" in entry && typeof entry.status === "string");
		const text = "text" in entry ? entry.text : undefined;
		assert.ok(text === undefined || typeof text === "string");
		return { task: entry.task, status: entry.status, text };
	});
}

/** Starts two independent Pi processes and carries all peer traffic through the proxy. */
export async function taskServers(registerCleanup: (cleanup: () => Promise<void>) => void) {
	const model = await scriptedModel();
	const servers: PiServer[] = [];
	let between: Awaited<ReturnType<typeof proxy>> | undefined;
	registerCleanup(async () => {
		const stopped = await Promise.allSettled([
			...servers.map((server) => server.stop()),
			between?.close(),
			model.close(),
		]);
		const errors = stopped.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
		if (errors.length > 0) throw new AggregateError(errors, "a task fixture did not stop");
	});
	const start = async (name: string) => {
		const server = await startServer({ name, model });
		servers.push(server);
		return server;
	};
	const [a, b] = await Promise.allSettled([start("task-caller"), start("task-receiver")]);
	if (a.status === "rejected") throw a.reason;
	if (b.status === "rejected") throw b.reason;
	const [caller, receiver] = [a.value, b.value];
	const network = await proxy(receiver.origin);
	between = network;
	await receiver.advertiseProxy(network.origin);
	return { caller, receiver, network, model };
}

type TaskServers = Awaited<ReturnType<typeof taskServers>>;

type ExpectedTask = {
	task: string;
	inputs: number;
	reports: readonly string[];
	session?: SessionId;
};

type Tool = "start" | "send" | "stop";

export const ANSWERED = "Input answered.";
export const CUT_SHORT = "Input cut short. It may have run.";
export const DROPPED = "Input dropped before it ran.";
export const CALLER_STOP = "Task stopped by the caller.";
export const RECEIVER_STOP = "Task stopped by the receiver.";
export const INPUT_LOST = "Input lost. It may have run.";
export const REVOKED = "Task lost (revoked). Its work may have run.";

function resultOf(model: ScriptedModel, prompt: string) {
	return observe(
		"model receives its peer tool result",
		() => model.requests().filter(({ said }) => said === prompt),
		(requests) => requests.some(({ results }) => results.length > 0),
	).then((requests) => {
		const result = requests.find(({ results }) => results.length > 0)?.results.at(-1);
		assert.ok(result);
		const json = /\{"task"\s*:\s*"[^"]+"\s*,\s*"state"\s*:\s*"[^"]+"\s*\}/.exec(result)?.[0];
		assert.ok(json, `peer tool result should carry its task and state: ${result}`);
		const value: unknown = JSON.parse(json);
		assert.ok(typeof value === "object" && value !== null && "task" in value && typeof value.task === "string");
		assert.ok("state" in value && typeof value.state === "string");
		return { task: value.task, state: value.state };
	});
}

/** Makes a link and one asking session in dedicated projects, so every receiver session belongs to this case. */
export async function taskPair(t: TestContext, { caller, receiver, network, model }: TaskServers, name: string) {
	const [calling, receiving] = await Promise.all([
		makeWorkspace(caller, PI_WORKSPACE, Project.name, `Calling ${name}`, { folder: caller.workFolder }),
		makeWorkspace(receiver, PI_WORKSPACE, Project.name, `Receiving ${name}`, { folder: receiver.workFolder }),
	]);
	const { incoming, code } = await asOwner(receiver, async (ctx) => {
		const incoming = await makeLink(ctx, receiving, IncomingKind.name, name, { limits: DEFAULT_LIMITS, lifeDays: 2 });
		const { offer } = await ctx.get(IncomingKind.contract, { workspace: receiving, thing: incoming });
		assert.ok(offer);
		return { incoming, code: (await offer({}, ctx)).code };
	});
	const outgoing = await asOwner(caller, async (ctx) => {
		const outgoing = await makeLink(ctx, calling, OutgoingKind.name, name, {});
		const link = await ctx.get(OutgoingKind.contract, { workspace: calling, thing: outgoing });
		assert.ok(link.readCode && link.redeem && link.setAddresses);
		assert.equal((await link.readCode({ code }, ctx)).addresses[0], network.origin);
		const release = network.hold();
		try {
			await link.redeem({ code }, ctx);
			await link.setAddresses({ addresses: [network.origin] }, ctx);
		} finally {
			release();
		}
		assert.ok(link.link);
		await until(
			link.link,
			(value) => value.state === "in-use",
			withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx),
		);
		return outgoing;
	});
	t.after(async () => {
		network.mend();
		await asOwner(caller, async (ctx) => {
			const { link, close } = await ctx.get(OutgoingKind.contract, { workspace: calling, thing: outgoing });
			assert.ok(link && close);
			const wait = withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx);
			if ((await until(link, () => true, wait)).state === "revoked") return;
			await close(ctx);
			await until(link, (value) => value.state === "closed", wait);
		});
	});
	const asking = sessionOf(await makeWorkspace(caller, calling, SessionWorkspace.name, "Asking agent", {}));
	let asks = 0;

	async function ask(verb: Tool, args: object, prefix = "") {
		const code = `return await tools.${agentTool(ToolsKind.name, verb)}(${JSON.stringify(args)});`.replaceAll(
			"HOLD:",
			"HOLD\\u003a",
		);
		const prompt = `${prefix} ${name} ask ${++asks} CALL:${JSON.stringify(code)}`.trim();
		await asOwner(caller, async (ctx) => {
			const { submit } = await conversation(ctx, asking);
			assert.ok(submit);
			await submit({ parts: [prompt], whenBusy: "followUp", requestId: uuidv7() }, ctx);
		});
		return resultOf(model, prompt);
	}

	function receiverSessions() {
		return sessions(receiver, receiving);
	}

	async function running(marker: string) {
		await observe(
			`receiver model starts ${marker}`,
			() => model.requests().some(({ said }) => said.startsWith("<handed-over>") && said.includes(marker)),
			Boolean,
		);
	}

	async function callerLink() {
		return asOwner(caller, async (ctx) => {
			const { link } = await ctx.get(OutgoingKind.contract, { workspace: calling, thing: outgoing });
			assert.ok(link);
			return until(link, () => true, withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx));
		});
	}

	function callerTask(task: string, state: OutgoingTaskState) {
		return asOwner(caller, async (ctx) => {
			const { tasks } = await ctx.get(OutgoingKind.contract, { workspace: calling, thing: outgoing });
			assert.ok(tasks);
			return until(
				tasks,
				({ rows }) => rows.some((row) => row.task === task && row.state === state),
				withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx),
			);
		});
	}

	function callerFirstInput(task: string) {
		return asOwner(caller, async (ctx) => {
			const { taskDetails } = await ctx.get(OutgoingKind.contract, { workspace: calling, thing: outgoing });
			assert.ok(taskDetails);
			return (await taskDetails({ task }, ctx))?.first;
		});
	}

	async function incomingTask(task: string) {
		return asOwner(receiver, async (ctx) => {
			const { tasks } = await ctx.get(IncomingKind.contract, { workspace: receiving, thing: incoming });
			assert.ok(tasks);
			const { rows } = await until(tasks, () => true, withAbortSignal(AbortSignal.timeout(TRANSITION_MS), ctx));
			return rows.find((row) => row.task === task);
		});
	}

	function reports() {
		return readReports(caller, asking);
	}

	async function counts(expected: readonly ExpectedTask[]) {
		const reportCount = expected.reduce((count, task) => count + task.reports.length, 0);
		const actualReports = await observe(
			"all outcomes in caller transcript",
			reports,
			(rows) => rows.length >= reportCount,
		);
		assert.equal(actualReports.length, reportCount);
		for (const { task, reports } of expected) {
			assert.deepEqual(
				actualReports.filter((row) => row.task.includes(task)).map((row) => row.status),
				reports,
			);
		}

		const found = await receiverSessions();
		const sessionCount = expected.filter(({ inputs }) => inputs > 0).length;
		assert.equal(found.length, sessionCount, "exactly one receiver session per placed task");
		const placed = new Set<string>();
		let inputCount = 0;
		for (const { session, name: sessionName } of found) {
			assert.ok(sessionName.includes(name), `session name includes its link: ${sessionName}`);
			const inputs = await drawnEntries(receiver, session, HANDED_OVER);
			const first = inputs[0];
			assert.ok(typeof first === "object" && first !== null && "task" in first && typeof first.task === "string");
			const wanted = expected.find(({ task }) => task === first.task);
			assert.ok(wanted);
			assert.ok(!placed.has(wanted.task), "a task only runs in one receiver session");
			placed.add(wanted.task);
			if (wanted.session !== undefined) assert.equal(session, wanted.session);
			assert.equal(inputs.length, wanted.inputs, "one receiver entry per asked input");
			const ids = inputs.map((entry) => {
				assert.ok(typeof entry === "object" && entry !== null && "task" in entry && entry.task === wanted.task);
				assert.ok("input" in entry && typeof entry.input === "string");
				return entry.input;
			});
			assert.equal(ids[0], wanted.task);
			assert.equal(new Set(ids).size, wanted.inputs);
			inputCount += inputs.length;
		}
		return { inputs: inputCount, reports: reportCount, sessions: sessionCount };
	}

	async function waitForReport(task: string, status: string) {
		await observe(
			`caller model receives ${status} for ${task}`,
			() =>
				model
					.requests()
					.some(({ said }) => said.startsWith("<peer-report>") && said.includes(task) && said.includes(status)),
			Boolean,
		);
	}

	return {
		start: (text: string, prefix?: string) => ask("start", { link: outgoing, text }, prefix),
		send: (task: string, text: string) => ask("send", { task, text }),
		stop: (task: string) => ask("stop", { task }),
		personStops: (session: SessionId) =>
			asOwner(receiver, async (ctx) => {
				const { abort } = await conversation(ctx, session);
				assert.ok(abort);
				await abort(ctx);
			}),
		revoke: () =>
			asOwner(receiver, async (ctx) => {
				const { revoke } = await ctx.get(IncomingKind.contract, { workspace: receiving, thing: incoming });
				assert.ok(revoke);
				await revoke(ctx);
			}),
		receiverSessions,
		callerLink,
		callerTask,
		callerFirstInput,
		incomingTask,
		running,
		reports,
		counts,
		waitForReport,
	};
}
