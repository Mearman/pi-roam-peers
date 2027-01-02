// The plugin's API for every host: its kinds, their ids and the shapes their members carry. Data only: every facet imports it.

import {
	admin,
	arr,
	bool,
	type IdOf,
	int,
	listOf,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	participant,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	ThingId,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import {
	type Limits as CoreLimits,
	DEFAULT_LIFE_DAYS,
	DEFAULT_LIMITS,
	IdSchema,
	LifeDaysSchema,
	LimitsSchema,
	MAX_ADDRESS_LENGTH,
	MAX_ADDRESSES,
	MAX_CODE_LENGTH,
	MAX_LIFE_DAYS,
	NameSchema,
	TextSchema,
	TimeSchema,
	VersionsSchema,
} from "./core/limits.ts";
import { SearchResults } from "./discovery/contract.ts";
import { messages } from "./messages.ts";
import { peersPlugin } from "./plugin.ts";

// The plugin's message catalogue, for translations.
export { messages } from "./messages.ts";

// What `core/` also checks, so the kinds and the codes accept the same values.
export { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS, MAX_LIFE_DAYS };
export const Limits = LimitsSchema;
export type Limits = CoreLimits;
export const LifeDays = LifeDaysSchema;
export const Name = NameSchema;

/** An address of a receiver, as a person accepted it (Q9). */
export const Address = str({ min: 1, max: MAX_ADDRESS_LENGTH });

/** The addresses of a link's receiver (Q2). */
export const Addresses = arr(Address, { min: 1, max: MAX_ADDRESSES });

/** A moment, in milliseconds since 1970. */
export const Time = TimeSchema;

/** An offer code as a person pasted it. It is a secret (V5). */
export const Code = str({ min: 1, max: MAX_CODE_LENGTH });

/** An id its caller chose for a task or an input. */
export const Id = IdSchema;

/** A text for a task's agent. The protocol's limit is on its bytes, which are never fewer than its characters (Q7). */
export const Text = TextSchema;

/** What both sides of a formed link know of it. */
const formed = { limits: Limits, expiresAt: Time } as const;

/** Why a link into this server ended. */
export const IncomingEnd = oneOf("revoked", "closed", "unconfirmed", "restored", "gone-back", "version");

/** Why a link into this server ended (see `IncomingEnd`). */
export type IncomingEnd = Static<typeof IncomingEnd>;

/** What is known of the other server once it redeemed the offer: the name it gives itself is its claim (V2). */
const redeemed = { claimedName: Name, person: PersonId, ...formed } as const;

/** A link into this server, as its Settings shows it. `person` is who made the offer. */
export const IncomingLink = union([
	obj({ state: lit("new") }),
	obj({ state: lit("offered"), offerEndsAt: Time, limits: Limits, lifeDays: LifeDays, person: PersonId }),
	obj({ state: lit("waiting"), ...redeemed }),
	obj({ state: lit("in-use"), ...redeemed, lastAskedAt: Time }),
	obj({ state: lit("expired"), ...redeemed, lastAskedAt: Time }),
	obj({
		state: lit("ended"),
		why: IncomingEnd,
		/** Whether the caller has asked since and been given that answer (L7). */
		callerTold: bool(),
		...redeemed,
		lastAskedAt: opt(Time),
	}),
]);

/** A link into this server (see `IncomingLink`). */
export type IncomingLink = Static<typeof IncomingLink>;

/** Why a link to another server was closed on this side. */
export const OutgoingEnd = oneOf("administrator", "restored", "gone-back", "version");

/** Why a link to another server was closed on this side (see `OutgoingEnd`). */
export type OutgoingEnd = Static<typeof OutgoingEnd>;

/** Why forming a link to another server failed. */
export const OutgoingFailure = oneOf("unanswered");

const contactFailures = [
	obj({ reason: lit("no-connection") }),
	obj({ reason: lit("not-this-server") }),
	obj({ reason: lit("other-version"), versions: VersionsSchema }),
] as const;

/** Failure to receive an authenticated answer. An unsealed version list is only a hint. */
export const ContactFailure = union(contactFailures);
export type ContactFailure = Static<typeof ContactFailure>;

/** What prevents the caller from using the last answer. */
export const ReachFailure = union([...contactFailures, obj({ reason: lit("bad-answer") })]);

export type ReachFailure = Static<typeof ReachFailure>;

const Reachability = union([obj({ reason: lit("reachable") }), ReachFailure]);

/** Why forming a link to another server failed (see `OutgoingFailure`). */
export type OutgoingFailure = Static<typeof OutgoingFailure>;

/** What the code told of the receiver: the name it gives itself is its claim (V2). */
const receiver = { claimedName: Name, addresses: Addresses, limits: Limits } as const;

/** What of a link being closed or closed is only there once the receiver had answered its redemption. */
const ending = { why: OutgoingEnd, ...receiver, expiresAt: opt(Time), lastAnswerAt: opt(Time) } as const;

/** What of a formed link changes with the receiver's answers. */
const answered = { ...receiver, expiresAt: Time, lastAnswerAt: Time } as const;

/** A link to another server, as its Settings shows it. */
export const OutgoingLink = union([
	obj({ state: lit("new") }),
	obj({
		state: lit("forming"),
		...receiver,
		lifeDays: LifeDays,
		expiresAt: opt(Time),
		lastAnswerAt: opt(Time),
		reachability: Reachability,
	}),
	obj({ state: lit("in-use"), ...answered, reachability: Reachability }),
	obj({ state: lit("expired"), ...answered, reachability: Reachability }),
	obj({ state: lit("revoked"), ...answered }),
	obj({ state: lit("closing"), ...ending, reachability: Reachability }),
	obj({
		state: lit("closed"),
		...ending,
		/** Whether the receiver confirmed the closing: if not, tasks may still run there (L8). */
		confirmed: bool(),
	}),
	obj({ state: lit("failed"), reason: OutgoingFailure, reachability: ReachFailure, ...receiver }),
]);

/** A link to another server (see `OutgoingLink`). */
export type OutgoingLink = Static<typeof OutgoingLink>;

/** The terms a code states, shown before anything is sent (F7). */
export const Terms = obj({ ...receiver, lifeDays: LifeDays });

/** The terms a code states (see `Terms`). */
export type Terms = Static<typeof Terms>;

/** An offer preview, including the code's own deadline by the receiver's clock. */
export const OfferPreview = obj({ ...receiver, lifeDays: LifeDays, codeExpiresAt: Time });
export type OfferPreview = Static<typeof OfferPreview>;

/** A task's state at the receiver (design 6.1). */
export const IncomingTaskState = oneOf("accepted", "working", "answered", "stopping", "failed", "stopped");

/** A task's state at the receiver (see `IncomingTaskState`). */
export type IncomingTaskState = Static<typeof IncomingTaskState>;

/** A task's state as the caller knows it (design 6.1). */
export const OutgoingTaskState = oneOf(
	"waiting",
	"running",
	"answered",
	"stopping",
	"failed",
	"stopped",
	"refused",
	"lost",
);

/** A task's state as the caller knows it (see `OutgoingTaskState`). */
export type OutgoingTaskState = Static<typeof OutgoingTaskState>;

/** The task list asks for one window of records at a time. */
export const TASK_PAGE_SIZE = 10;

/** A follow-up and the outcome this side knows about. */
const TaskInput = obj({
	id: Id,
	text: opt(str()),
	state: oneOf("waiting", "accepted", "answered", "refused", "cut-short", "dropped", "lost"),
	answer: opt(str()),
	cut: opt(bool()),
	silent: opt(bool()),
	possiblyUndelivered: opt(bool()),
	refusal: opt(str()),
});
export type TaskInput = Static<typeof TaskInput>;

/** A bounded part of a task's input record, with its first input and most recent answer. */
export const TaskDetails = obj({
	name: opt(str()),
	askedBy: opt(str()),
	possiblyUndelivered: opt(bool()),
	first: TaskInput,
	lastAnswer: opt(TaskInput),
	followUps: arr(TaskInput),
	moreAfter: opt(int()),
});
export type TaskDetails = Static<typeof TaskDetails>;

export const TaskDetailsRequest = obj({ task: Id, after: opt(int()) });
export type TaskDetailsRequest = Static<typeof TaskDetailsRequest>;
export const TaskDetailsResult = union([TaskDetails, nul()]);

const taskFields = {
	task: Id,
	askedAt: Time,
	endedAt: opt(Time),
	revision: int(),
	handedOn: opt(union([obj({ pending: int(), at: Time }), obj({ left: int(), at: Time })])),
	stoppedBy: opt(oneOf("caller", "receiver")),
	failure: opt(oneOf("no-session", "no-model", "error", "unclear")),
};

/** One task of a link into this server, with the caller's claimed identity. */
export const IncomingTask = obj({
	...taskFields,
	state: IncomingTaskState,
	claimedAsker: str(),
	session: opt(SessionId),
});
export type IncomingTask = Static<typeof IncomingTask>;

/** One task of a link to another server. */
export const OutgoingTask = obj({
	...taskFields,
	state: OutgoingTaskState,
	asker: str(),
	askerSession: opt(SessionId),
	refusal: opt(str()),
});
export type OutgoingTask = Static<typeof OutgoingTask>;

/** The state recorded when an ask commits, before any network request. */
export const Asked = obj({ task: Id, state: OutgoingTaskState });
export type Asked = Static<typeof Asked>;

/** One link into this server, living in the place its tasks run in. */
export const IncomingKind = peersPlugin.thing("incoming", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	placeAtLeast: admin,
	state: { link: IncomingLink, tasks: listOf(IncomingTask) },
	methods: {
		moreTasks: method(),
		taskDetails: method(TaskDetailsRequest, TaskDetailsResult),
		stop: method(obj({ task: Id })),
		/** Makes an offer and answers its code, the only time it is shown (F2). */
		offer: method(obj({}), obj({ code: Code, omittedAddresses: arr(str()) })),
		/** Withdraws an offer nobody used. */
		withdraw: method(),
		setLimits: method(obj({ limits: Limits })),
		/** Sets the expiry `lifeDays` days from now, also after it has passed (L6). */
		setExpiry: method(obj({ lifeDays: LifeDays })),
		revoke: method(),
	},
	ticks: {
		read: {
			label: messages.message("tickIncomingRead"),
			for: "people",
			gives: ["link", "tasks", "moreTasks", "taskDetails"],
			atLeast: admin,
		},
		manage: {
			label: messages.message("tickIncomingManage"),
			for: "people",
			gives: ["read", "offer", "withdraw", "setLimits", "setExpiry", "revoke", "stop"],
			atLeast: admin,
		},
	},
	input: obj({ limits: Limits, lifeDays: LifeDays }),
});

/** An incoming link's thing id. */
export type IncomingId = IdOf<typeof IncomingKind>;

/** One link to another server, living in the place that may use it. */
export const OutgoingKind = peersPlugin.thing("outgoing", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	placeAtLeast: admin,
	state: {
		link: OutgoingLink,
		tasks: listOf(OutgoingTask),
		/** Whether the agents of its place may use the link: Pi names one session's agents at a time, never all (L9). */
		agentsMayUse: bool(),
	},
	methods: {
		moreTasks: method(),
		taskDetails: method(TaskDetailsRequest, TaskDetailsResult),
		/** The terms a code states, with nothing sent (F7). */
		readCode: method(obj({ code: Code }), OfferPreview),
		/** Redeems a code's offer. */
		redeem: method(obj({ code: Code, address: opt(Address), replaceLast: opt(bool()) })),
		/** Looks for unverified address suggestions while the person has the search open. */
		searchPeers: method(obj({}), SearchResults),
		setAddresses: method(obj({ addresses: Addresses })),
		/** Lets the agents of its place use the link, or stops them all (L9). */
		setAgentsMayUse: method(obj({ allowed: bool() })),
		/** Asks the receiver to close the link (L8). */
		close: method(),
		/** Stops asking a receiver that has not confirmed the closing (L8). */
		giveUp: method(),
		/** Starts task `task` with `text`. */
		start: method(obj({ task: Id, text: Text, name: opt(Name) }), Asked),
		/** Sends follow-up `input` to task `task`. */
		send: method(obj({ task: Id, input: Id, text: Text }), Asked),
		stop: method(obj({ task: Id }), Asked),
	},
	ticks: {
		read: {
			label: messages.message("tickOutgoingRead"),
			gives: ["link", "tasks", "moreTasks", "taskDetails", "agentsMayUse"],
			atLeast: viewer,
		},
		// Use covers all three asks. The other stop grants are checked against the asker in the store (L9).
		use: {
			label: messages.message("tickOutgoingUse"),
			gives: ["read", "start", "send", "stop"],
			atLeast: participant,
		},
		stopOwn: {
			label: messages.message("tickOutgoingStopOwn"),
			for: "agents",
			gives: ["stop"],
			atLeast: viewer,
		},
		manage: {
			label: messages.message("tickOutgoingManage"),
			for: "people",
			gives: [
				"read",
				"readCode",
				"redeem",
				"searchPeers",
				"setAddresses",
				"setAgentsMayUse",
				"close",
				"giveUp",
				"stop",
			],
			atLeast: admin,
		},
	},
	input: obj({}),
});

/** An outgoing link's thing id. */
export type OutgoingId = IdOf<typeof OutgoingKind>;

/** A session worker can check whether its task link survived startup. */
export const RestoreGate = peersPlugin.remote("restore-gate", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: { blocked: method(undefined, bool()) },
});

/** The agents' tools' switches, in the order Settings shows them. */
export const TOOL_SWITCHES = ["links", "start", "send", "stop", "tasks"] as const;

/** The agents' tools with a switch each, seeded in Pi. */
export const ToolsKind = peersPlugin.thing("tools", toolSwitches(TOOL_SWITCHES, "Linked Pis"));

/** An incoming link's state in the server owner's inventory. */
export const IncomingInventoryEntry = obj({
	thing: ThingId,
	state: oneOf("new", "offered", "waiting", "in-use", "expired", "ended"),
	why: opt(IncomingEnd),
});

/** An outgoing link's state in the server owner's inventory. */
export const OutgoingInventoryEntry = obj({
	thing: ThingId,
	state: oneOf("new", "forming", "in-use", "expired", "revoked", "closing", "closed", "failed"),
	why: opt(OutgoingEnd),
});

/** One per Pi. Only people with Admin of Pi can read the live inventory. */
export const LinkInventoryKind = peersPlugin.thing("link-inventory", {
	version: 1,
	seed: { name: "Peer links on this Pi", input: {} },
	input: obj({}),
	state: {
		incoming: listOf(IncomingInventoryEntry),
		outgoing: listOf(OutgoingInventoryEntry),
	},
	ticks: {
		read: {
			label: messages.message("tickLinkInventory"),
			atLeast: admin,
			for: "people",
			gives: ["incoming", "outgoing"],
		},
	},
});
/** A report drawn in the asking session's transcript. Its optional text is untrusted. */
export type PeerReportData = { from: string; task: string; status: string; text?: string };
export const PeerReport = peersPlugin.entry<PeerReportData>("peer-report");

/** Read-only delivery lookup on the worker that owns the conversation, for the server alone. */
export const PeerReportReceipt = peersPlugin.remote("peer-report-receipt", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		read: method(
			obj({ conversation: ConversationKey, requestId: str() }),
			oneOf("accepted", "missing", "unavailable"),
		),
	},
});

/** Pi 1.12 scopes SessionControl's durable request ids by the plugin author. */
export function peerReportSubmissionKey(requestId: string): string {
	return `inputs:plugin:${peersPlugin.name}:${requestId}`;
}
