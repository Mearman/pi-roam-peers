// The plugin's API for every host: its three kinds, their ids and the shapes their members carry. Data only: every facet imports it.

import {
	admin,
	arr,
	bool,
	type IdOf,
	int,
	lit,
	method,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { peersPlugin } from "./plugin.ts";

// The plugin's message catalogue, for translations.
export { messages } from "./messages.ts";

/** What an offer allows its caller (design L4). */
export const Limits = obj({
	followUps: bool(),
	/** The most tasks of the link that may be accepted or working at the same time. */
	tasksAtOnce: int({ min: 1, max: 20 }),
	/** Whether a task's agents may hand work over the receiver's own links. */
	onward: bool(),
});

/** What an offer allows its caller (see `Limits`). */
export type Limits = Static<typeof Limits>;

/** The limits of an offer nobody changed (L4). */
export const DEFAULT_LIMITS: Limits = { followUps: true, tasksAtOnce: 3, onward: false };

/** How many days after the redemption of its offer a link nobody changed stops accepting new work (L4). */
export const DEFAULT_LIFE_DAYS = 30;

/** The furthest ahead an expiry is ever set, in days (L6). */
export const MAX_LIFE_DAYS = 365;

/** A number of days a link lasts, or lasts from now. */
export const LifeDays = int({ min: 1, max: MAX_LIFE_DAYS });

/** A name a server or a person gave: no control characters. */
export const Name = str({ min: 1, max: 80, pattern: "^\\P{Cc}+$" });

/** An address of a receiver, as a person accepted it (Q9). */
export const Address = str({ min: 1, max: 300 });

/** The addresses of a link's receiver (Q2). */
export const Addresses = arr(Address, { min: 1, max: 8 });

/** A moment, in milliseconds since 1970. */
export const Time = int({ min: 0 });

/** An offer code as a person pasted it. It is a secret (V5). */
export const Code = str({ min: 1, max: 4_000 });

/** An id its caller chose for a task or an input. */
export const Id = str({ pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });

/** A text for a task's agent. The protocol's limit is on its bytes, which are never fewer than its characters (Q7). */
export const Text = str({ min: 1, max: 128 * 1024 });

/** What both sides of a formed link know of it. */
const formed = { limits: Limits, expiresAt: Time } as const;

/** Why a link into this server ended. */
export const IncomingEnd = oneOf("revoked", "closed", "unconfirmed", "restored", "gone-back");

/** Why a link into this server ended (see `IncomingEnd`). */
export type IncomingEnd = Static<typeof IncomingEnd>;

/** What is known of the other server once it redeemed the offer: the name it gives itself is its claim (V2). */
const redeemed = { claimedName: Name, person: str(), ...formed } as const;

/** A link into this server, as its Settings shows it. `person` is who made the offer. */
export const IncomingLink = union([
	obj({ state: lit("new") }),
	obj({ state: lit("offered"), offerEndsAt: Time, limits: Limits, lifeDays: LifeDays, person: str() }),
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
export const OutgoingEnd = oneOf("administrator", "restored", "gone-back");

/** Why a link to another server was closed on this side (see `OutgoingEnd`). */
export type OutgoingEnd = Static<typeof OutgoingEnd>;

/** Why forming a link to another server failed. */
export const OutgoingFailure = oneOf("unanswered");

/** Why forming a link to another server failed (see `OutgoingFailure`). */
export type OutgoingFailure = Static<typeof OutgoingFailure>;

/** What the code told of the receiver: the name it gives itself is its claim (V2). */
const receiver = { claimedName: Name, addresses: Addresses, limits: Limits } as const;

/** What of a link being closed or closed is only there once the receiver had answered its redemption. */
const ending = { why: OutgoingEnd, ...receiver, expiresAt: opt(Time), lastAnswerAt: opt(Time) } as const;

/** What of a formed link changes with the receiver's answers. */
const answered = { ...receiver, expiresAt: Time, lastAnswerAt: Time } as const;

/** A link to another server, as its Settings shows it. `reachable` says whether the receiver can be reached now. */
export const OutgoingLink = union([
	obj({ state: lit("new") }),
	obj({
		state: lit("forming"),
		...receiver,
		lifeDays: LifeDays,
		expiresAt: opt(Time),
		lastAnswerAt: opt(Time),
		reachable: bool(),
	}),
	obj({ state: lit("in-use"), ...answered, reachable: bool() }),
	obj({ state: lit("expired"), ...answered, reachable: bool() }),
	obj({ state: lit("revoked"), ...answered }),
	obj({ state: lit("closing"), ...ending, reachable: bool() }),
	obj({
		state: lit("closed"),
		...ending,
		/** Whether the receiver confirmed the closing: if not, tasks may still run there (L8). */
		confirmed: bool(),
	}),
	obj({ state: lit("failed"), reason: OutgoingFailure, ...receiver }),
]);

/** A link to another server (see `OutgoingLink`). */
export type OutgoingLink = Static<typeof OutgoingLink>;

/** The terms a code states, shown before anything is sent (F7). */
export const Terms = obj({ ...receiver, lifeDays: LifeDays });

/** The terms a code states (see `Terms`). */
export type Terms = Static<typeof Terms>;

/** A task's state at the receiver (design 6.1). */
export const IncomingTaskState = oneOf("accepted", "working", "answered", "failed", "stopped");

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

/** One task of a link into this server (V4); who asked is as the caller states it (V2). */
export const IncomingTask = obj({
	task: Id,
	state: IncomingTaskState,
	claimedAsker: str(),
	askedAt: Time,
	endedAt: opt(Time),
});

/** One task of a link to another server (V4). */
export const OutgoingTask = obj({
	task: Id,
	state: OutgoingTaskState,
	asker: str(),
	askedAt: Time,
	endedAt: opt(Time),
});

/** One link into this server, living in the place its tasks run in. */
export const IncomingKind = peersPlugin.thing("incoming", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	placeAtLeast: admin,
	state: { link: IncomingLink, tasks: arr(IncomingTask) },
	methods: {
		/** Makes an offer and answers its code, the only time it is shown (F2). */
		offer: method(obj({}), Code),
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
			gives: ["link", "tasks"],
			atLeast: admin,
		},
		manage: {
			label: messages.message("tickIncomingManage"),
			for: "people",
			gives: ["read", "offer", "withdraw", "setLimits", "setExpiry", "revoke"],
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
		tasks: arr(OutgoingTask),
		/** Whether the agents of its place may use the link: Pi names one session's agents at a time, never all (L9). */
		agentsMayUse: bool(),
	},
	methods: {
		/** The terms a code states, with nothing sent (F7). */
		readCode: method(obj({ code: Code }), Terms),
		/** Redeems a code's offer. */
		redeem: method(obj({ code: Code })),
		setAddresses: method(obj({ addresses: Addresses })),
		/** Lets the agents of its place use the link, or stops them all (L9). */
		setAgentsMayUse: method(obj({ allowed: bool() })),
		/** Asks the receiver to close the link (L8). */
		close: method(),
		/** Stops asking a receiver that has not confirmed the closing (L8). */
		giveUp: method(),
		/** Starts task `task` with `text`. */
		start: method(obj({ task: Id, text: Text, name: opt(Name) })),
		/** Sends follow-up `input` to task `task`. */
		send: method(obj({ task: Id, input: Id, text: Text })),
		stop: method(obj({ task: Id })),
	},
	ticks: {
		read: {
			label: messages.message("tickOutgoingRead"),
			gives: ["link", "tasks", "agentsMayUse"],
			atLeast: viewer,
		},
		// Starting, following up and stopping are one tick, so they are taken together (L9).
		use: {
			label: messages.message("tickOutgoingUse"),
			gives: ["read", "start", "send", "stop"],
			atLeast: participant,
		},
		manage: {
			label: messages.message("tickOutgoingManage"),
			for: "people",
			gives: ["read", "readCode", "redeem", "setAddresses", "setAgentsMayUse", "close", "giveUp"],
			atLeast: admin,
		},
	},
	input: obj({}),
});

/** An outgoing link's thing id. */
export type OutgoingId = IdOf<typeof OutgoingKind>;

/** The agents' tools' switches, in the order Settings shows them. */
export const TOOL_SWITCHES = ["links", "start", "send", "stop", "tasks"] as const;

/** The agents' tools with a switch each, seeded in Pi. */
export const ToolsKind = peersPlugin.thing("tools", toolSwitches(TOOL_SWITCHES, "Linked Pis"));
