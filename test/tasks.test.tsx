// W25 component tests exercise the shared task view and its controls in Pi's browser harness.

import assert from "node:assert/strict";
import { it } from "node:test";
import { invalid } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { within } from "@testing-library/dom";
import { type IncomingTask, OutgoingKind, type OutgoingTask, type TaskDetails } from "../src/contract.ts";
import { TasksList, TasksView } from "../src/page/tasks.tsx";

const task = "053422fa-068b-4ede-980b-058f0bae65f5";
const first = { id: task, state: "answered", text: "<img src=x onerror=alert(1)>\nAnother line" } as const;
const detail: TaskDetails = {
	first,
	lastAnswer: { id: task, state: "answered", answer: "The last answer" },
	followUps: [{ id: "follow-up", state: "refused", text: "Did it run?", refusal: "Refused by the peer" }],
	moreAfter: 1,
};
const row = { task, askedAt: 1_700_000_000_000, revision: 1 };
const callerStates: [OutgoingTask["state"], string][] = [
	["waiting", "Waiting to be confirmed"],
	["running", "Running"],
	["answered", "Answered"],
	["stopping", "Stop asked, not confirmed"],
	["failed", "Failed"],
	["stopped", "Stopped"],
	["refused", "Refused"],
	["lost", "Lost"],
];
const receiverStates: [IncomingTask["state"], string][] = [
	["accepted", "Accepted"],
	["working", "Working"],
	["answered", "Answered"],
	["stopping", "Stop asked, not confirmed"],
	["failed", "Failed"],
	["stopped", "Stopped"],
];

it("V4, T20 and L9: shows caller states and readable task history without Use", async () => {
	const page = await componentPage();
	page.render(
		<TasksList
			rows={callerStates.map(([state], index) => ({
				...row,
				task: String(index),
				asker: "Caller",
				state,
				...(state === "stopped" ? { handedOn: { pending: 2, at: row.askedAt } } : {}),
			}))}
			readDetails={async ({ task }) => (task === "5" ? { ...detail, possiblyUndelivered: true } : detail)}
			moreTasks={undefined}
		/>,
	);
	const rows = await page.screen.findAllByRole("listitem", { name: "Task" });
	for (const [index, [, words]] of callerStates.entries()) {
		const entry = rows[index];
		assert.ok(entry);
		assert.ok(within(entry).getByText(words, { selector: "strong" }));
	}
	await page.screen.findAllByText("<img src=x onerror=alert(1)>", { selector: "h3" });
	assert.equal(document.querySelector("img"), null);
	const stopped = rows[5];
	assert.ok(stopped);
	assert.ok(within(stopped).getByText(/^2 tasks handed on/));
	await within(stopped).findByText("Report possibly not delivered");
	assert.equal(page.screen.queryByRole("button", { name: "Stop" }), null);
	assert.equal(page.screen.queryByRole("button", { name: "Hand over" }), null);
	assert.equal(page.screen.queryByRole("button", { name: "Send follow-up" }), null);
});

it("V1, V4 and T20: shows receiver states, claimed identity and the local session link", async () => {
	const page = await componentPage();
	const received: IncomingTask[] = receiverStates.map(([state], index) => ({
		...row,
		task: String(index),
		claimedAsker: "Caller",
		state,
	}));
	page.render(
		<TasksList
			rows={received}
			readDetails={async () => detail}
			moreTasks={undefined}
			sessionLink={() => "/at/local-session"}
			stop={async () => null}
		/>,
	);
	const rows = await page.screen.findAllByRole("listitem", { name: "Task" });
	for (const [index, [, words]] of receiverStates.entries()) {
		const entry = rows[index];
		assert.ok(entry);
		assert.ok(within(entry).getByText(words, { selector: "strong" }));
	}
	assert.ok(page.screen.getAllByText("Asked by “Caller”, as the other server states it").length);
	assert.equal(
		page.screen.getAllByRole("link", { name: "Open session" })[0]?.getAttribute("href"),
		"/at/local-session",
	);
	assert.equal(page.screen.queryByRole("button", { name: "Send follow-up" }), null);
});

it("L9 and V4: presses hand over, follow-up, stop and both More controls", async () => {
	const page = await componentPage();
	const calls: unknown[] = [];
	const record = { ...row, state: "answered", asker: "Caller" } satisfies OutgoingTask;
	page.render(
		<TasksList
			rows={[record]}
			readDetails={async (request) =>
				request.after === undefined
					? detail
					: {
							...detail,
							followUps: [{ id: "next", text: "An older record", state: "dropped" }],
							moreAfter: undefined,
						}
			}
			moreTasks={async () => {
				calls.push("more");
			}}
			start={async (args) => {
				calls.push(args);
				if (calls.length === 1) throw invalid("args", "Please try again");
			}}
			send={async (args) => {
				calls.push(args);
			}}
			stop={async (args) => {
				calls.push(args);
			}}
		/>,
	);
	await page.user.type(await page.screen.findByRole("textbox", { name: "Task text" }), "Check the outcome");
	await page.user.click(page.screen.getByRole("button", { name: "Hand over" }));
	await page.screen.findByText("Please try again");
	await page.user.click(page.screen.getByRole("button", { name: "Hand over" }));
	await page.user.type(page.screen.getByRole("textbox", { name: "Follow-up text" }), "And check the tests");
	await page.user.click(page.screen.getByRole("button", { name: "Send follow-up" }));
	await page.user.click(page.screen.getByRole("button", { name: "Stop" }));
	await page.user.click(page.screen.getByRole("button", { name: "More tasks" }));
	await page.user.click(await page.screen.findByRole("button", { name: "More follow-ups" }));
	await page.screen.findByText("An older record");
	assert.deepEqual(calls, [
		{ task: firstId(calls[0]), text: "Check the outcome" },
		{ task: firstId(calls[0]), text: "Check the outcome" },
		{ task, input: inputId(calls[2]), text: "And check the tests" },
		{ task },
		"more",
	]);
});

it("L9: the registered caller view removes the hand-over field when Use is revoked live", async () => {
	const page = await componentPage({ as: "admin" });
	const link = await page.make(OutgoingKind);
	page.show(link, TasksView);
	await page.screen.findByRole("textbox", { name: "Task text" });
	await page.setRole("viewer");
	await page.loaded();
	await page.screen.findByText("No tasks yet");
	assert.equal(page.screen.queryByRole("textbox", { name: "Task text" }), null);
});

function firstId(value: unknown): string {
	assert.ok(value && typeof value === "object" && "task" in value && typeof value.task === "string");
	assert.match(value.task, /^[0-9a-f-]{36}$/);
	return value.task;
}

function inputId(value: unknown): string {
	assert.ok(value && typeof value === "object" && "input" in value && typeof value.input === "string");
	assert.match(value.input, /^[0-9a-f-]{36}$/);
	return value.input;
}
