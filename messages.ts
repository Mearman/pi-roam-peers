// The plugin's texts that people read.

import type {
	IncomingEnd,
	IncomingLink,
	IncomingTaskState,
	OutgoingEnd,
	OutgoingFailure,
	OutgoingLink,
	OutgoingTaskState,
	ReachFailure,
} from "./contract.ts";
import { peersPlugin } from "./plugin.ts";

/** The plugin's texts, by key. */
export const messages = peersPlugin.messages({
	en: {
		pluginTitle: "Linked Pis",
		kindIncoming: "Link from a peer",
		kindOutgoing: "Linked Pi",
		tickIncomingRead: "See the link and its tasks",
		tickIncomingManage: "Manage the link",
		tickOutgoingRead: "See the link and its tasks",
		tickOutgoingUse: "Start, follow up and stop tasks",
		tickOutgoingStopOwn: "Stop work handed over by this session",
		tickOutgoingManage: "Manage the link",
		agentsMayUse: "Agents here may use this link",
		kindLinkInventory: "Peer links on this Pi",
		tickLinkInventory: "See all peer links on this Pi",
		noPeerLinks: "No peer links",
		followUps: "Follow-ups",
		tasksAtOnce: "Tasks at once",
		onward: "Onward delegation",
		allowed: "Allowed",
		disallowed: "Not allowed",
		incomingWhat: "A linked Pi can start tasks here, read their reports and stop them within the limits you set.",
		incomingSafePlace: "A place of its own that shares nothing with other places is the safe choice.",
		lifeDays: (max: number) => `Link life in days (1 to ${max})`,
		expiryDays: (max: number) => `Days from now until expiry (1 to ${max})`,
		invalidLimits: "Enter a valid number of tasks at once.",
		invalidLife: (max: number) => `Enter a whole number of days from 1 to ${max}.`,
		lastsDays: (days: number) => `Lasts ${days} days from forming`,
		expiresAt: "Expiry",
		offeredBy: "Offered by",
		unknownOfferer: "Person unavailable",
		lastAsked: "Last asked",
		offerCountdown: (minutes: number, seconds: string) => `Offer code expires in ${minutes}:${seconds}`,
		makeOffer: "Make offer",
		withdrawOffer: "Withdraw offer",
		offerCode: "Offer code",
		copyCode: "Copy code",
		copyFailed: "Could not copy the offer code.",
		omittedAddresses: (addresses: string) => `Addresses left out of the offer: ${addresses}`,
		saveLimits: "Save limits",
		setExpiry: "Set expiry",
		revokeOffer: "Revoke link",
		revokeTitle: "Revoke this link?",
		revokeWarning: "Running tasks will stop.",
		confirmRevoke: "Revoke",
		removeEnded: "Remove from the list",
		removeWarning: "The other Pi may no longer be told why this link ended.",
		confirmRemove: "Remove ended link",

		// A name another server gave itself is never shown as fact (V2).
		claimedName: (name: string) => `Calls itself “${name}”`,
		claimedAsker: (name: string) => `Asked by “${name}”, as the other server states it`,

		incomingNew: "No offer made yet",
		incomingOffered: "Offer made, waiting to be used",
		incomingWaiting: "Offer used, waiting for the other server to confirm",
		incomingInUse: "In use",
		incomingExpired: "Expired: no new work is accepted",
		incomingEnded: "Ended",
		incomingEndRevoked: "Revoked here",
		incomingEndClosed: "Closed by the other server",
		incomingEndUnconfirmed: "The other server never confirmed the link",
		incomingEndRestored: "Ended because this server’s records were put back from a copy",
		incomingEndGoneBack: "One of the two servers went back to older records",
		incomingEndVersion: "This server no longer supports the link’s protocol version",
		callerTold: "The other server has been told",
		callerNotTold: "The other server has not been told yet",

		peerAddresses: "Receiver addresses",
		addressesOnePerLine: "Receiver addresses, one per line",
		saveAddresses: "Save addresses",
		lastAnswer: "Last answer",
		peerDiscovery: "Peer discovery",
		manageAnnouncement: "Manage peer discovery",
		announce: "Let other Pis find this one",
		announceOn: "On",
		announceOff: "Off",
		announcementName: "Public name for this Pi",
		lanNeedsHttps: "This Pi needs an HTTPS address to be found on the local network.",
		saveAnnouncementName: "Save public name",
		findPeers: "Find Pis",
		closeSearch: "Close search",
		searchingPeers: "Looking for other Pis…",
		noPeers: "No Pis found",
		sourceFailed: (source: string) => `${source}: search failed`,
		sourceTimedOut: (source: string) => `${source}: search timed out`,
		sourceNotInstalled: (source: string) => `${source}: not installed`,
		sourceNotRunning: (source: string) => `${source}: not running`,
		sourceSignedOut: (source: string) => `${source}: signed out`,
		sourceNotOffered: (source: string) => `${source}: Pi listing not offered`,
		sourceUnreachable: (source: string) => `${source}: could not read the Pi listing`,
		greeted: "Greeting answered. Unverified.",
		notGreeted: "No greeting. Unverified.",
		unnamedPeer: "Unnamed Pi",
		directAddressNeeded: "Unverified. Use a direct address to link.",
		additionalAddress: "Additional receiver address",
		badAdditionalAddress: "Enter an HTTPS origin, or an HTTP origin on this machine.",
		addressesFull: (address: string) =>
			`The offer already has eight addresses. To add this address, replace ${address}.`,
		tooManyAddresses: "Keep up to eight addresses. Remove one before saving another.",
		formAndReplace: "Form link and replace last address",
		readCode: "Read offer code",
		pasteCode: "Paste offer code",
		badCode: "This is not an offer code.",
		oldCode: "This offer code’s ten minutes appear to be over by this Pi’s clock.",
		formLink: "Form link",
		giveUpLink: "Give up",
		closeLink: "Close link",
		closeTitle: "Close this link?",
		closeWarning: "Running tasks stop when the other Pi receives the close request.",
		confirmClose: "Close",
		outgoingKnownExpiry: "The last reported expiry has passed.",
		outgoingNew: "No code entered yet",
		outgoingForming: "Forming the link, not finished",
		outgoingInUse: "In use",
		outgoingExpired: "Expired: no new work can be handed over",
		outgoingRevoked: "Revoked by the other server",
		outgoingClosing: "Closing, not confirmed: tasks may still run on the other server",
		outgoingClosed: "Closed",
		outgoingFailed: "The link could not be formed",
		outgoingEndAdministrator: "Closed here",
		outgoingEndRestored: "Ended because this server’s records were put back from a copy",
		outgoingEndGoneBack: "One of the two servers went back to older records",
		outgoingEndVersion:
			"This server no longer supports the link’s protocol version: tasks may still run on the other server",
		outgoingGivenUp: "The other server never confirmed the closing: tasks may still run there",
		outgoingFailureUnanswered: "No answer came in time. The code may have been used, withdrawn or too old.",
		reachable: "The other server can be reached",
		unreachable: "No connection to the other server",
		notThisServer: "The answer could not be verified as coming from the other server",
		badAnswer: "The other server's report page is missing a report",
		otherVersion: (versions: string) => `Unverified hint: the address advertised protocol versions ${versions}`,

		taskWaiting: "Waiting to be confirmed",
		taskAccepted: "Accepted",
		taskRunning: "Running",
		taskWorking: "Working",
		taskAnswered: "Answered",
		taskStopping: "Stop asked, not confirmed",
		taskFailed: "Failed",
		taskStopped: "Stopped",
		taskRefused: "Refused",
		taskLost: "Lost",
		tasksView: "Tasks",
		taskRow: "Task",
		noTasks: "No tasks yet",
		moreTasks: "More tasks",
		moreFollowUps: "More follow-ups",
		handOver: "Hand over",
		taskText: "Task text",
		followUpText: "Follow-up text",
		sendFollowUp: "Send follow-up",
		stopTask: "Stop",
		taskAsker: (name: string) => `Asked by ${name}`,
		taskEnded: "Ended",
		openTaskSession: "Open session",
		stoppedByCaller: "Stopped by the caller",
		stoppedByReceiver: "Stopped at the receiver",
		taskNoSession: "The task session was unavailable",
		taskNoModel: "No model was available",
		taskError: "The session ended with an error",
		taskUnclear: "The receiver could not tell whether the input ran",
		handedOnPending: (count: number) => `${count} tasks handed on are awaiting confirmation as ended. Last reported`,
		handedOnLeft: (count: number) => `${count} tasks handed on could not be confirmed as ended. Last reported`,
		lastTaskAnswer: "Last answer",
		possiblyUndelivered: "Report possibly not delivered",
		noTaskReply: "No reply",
		taskReplyCut: "Answer truncated by the receiver",
		inputCutShort: "Cut short, may have run",
		inputDropped: "Dropped",
		taskTextTooLong: "The text is too long to send over the link.",
	},
});

/** A key of the catalogue. */
type Key = Parameters<typeof messages.message>[0];

/** The error of a method whose work is not there yet. */
export const NOT_BUILT = "peers: not built yet";

/** The key of each state's words, for a link into this server. */
export const INCOMING_STATE_KEYS = {
	new: "incomingNew",
	offered: "incomingOffered",
	waiting: "incomingWaiting",
	"in-use": "incomingInUse",
	expired: "incomingExpired",
	ended: "incomingEnded",
} as const satisfies Record<IncomingLink["state"], Key>;

/** The key of the words for why a link into this server ended. */
export const INCOMING_END_KEYS = {
	revoked: "incomingEndRevoked",
	closed: "incomingEndClosed",
	unconfirmed: "incomingEndUnconfirmed",
	restored: "incomingEndRestored",
	"gone-back": "incomingEndGoneBack",
	version: "incomingEndVersion",
} as const satisfies Record<IncomingEnd, Key>;

/** The key of each state's words, for a link to another server. */
export const OUTGOING_STATE_KEYS = {
	new: "outgoingNew",
	forming: "outgoingForming",
	"in-use": "outgoingInUse",
	expired: "outgoingExpired",
	revoked: "outgoingRevoked",
	closing: "outgoingClosing",
	closed: "outgoingClosed",
	failed: "outgoingFailed",
} as const satisfies Record<OutgoingLink["state"], Key>;

/** The key of the words for why a link to another server was closed here. */
export const OUTGOING_END_KEYS = {
	administrator: "outgoingEndAdministrator",
	restored: "outgoingEndRestored",
	"gone-back": "outgoingEndGoneBack",
	version: "outgoingEndVersion",
} as const satisfies Record<OutgoingEnd, Key>;

/** The key of the words for why forming a link failed. */
export const OUTGOING_FAILURE_KEYS = {
	unanswered: "outgoingFailureUnanswered",
} as const satisfies Record<OutgoingFailure, Key>;

/** The key of each task state's words, at the receiver. */
export const INCOMING_TASK_KEYS = {
	accepted: "taskAccepted",
	working: "taskWorking",
	answered: "taskAnswered",
	stopping: "taskStopping",
	failed: "taskFailed",
	stopped: "taskStopped",
} as const satisfies Record<IncomingTaskState, Key>;

/** The key of each task state's words, at the caller. */
export const OUTGOING_TASK_KEYS = {
	waiting: "taskWaiting",
	running: "taskRunning",
	answered: "taskAnswered",
	stopping: "taskStopping",
	failed: "taskFailed",
	stopped: "taskStopped",
	refused: "taskRefused",
	lost: "taskLost",
} as const satisfies Record<OutgoingTaskState, Key>;

/** Words for the last attempt to reach a receiver. */
export const REACHABILITY_KEYS = {
	reachable: "reachable",
	"no-connection": "unreachable",
	"not-this-server": "notThisServer",
	"bad-answer": "badAnswer",
	"other-version": "otherVersion",
} as const satisfies Record<ReachFailure["reason"] | "reachable", Key>;
