import { arr, bool, lit, nul, obj, oneOf, opt, str, ThingId, union } from "@earendil-works/pi-roam/v1";
import { Id, Limits, Name, OutgoingTaskState, Time } from "../contract.ts";

/** Agent-facing links keep the local label and the receiver's own claim distinct. */
export const LinkCards = arr(
	obj({
		link: ThingId,
		name: str(),
		claimedName: opt(Name),
		state: oneOf("new", "forming", "in-use", "expired", "revoked", "closing", "closed", "failed"),
		limits: opt(Limits),
		expiresAt: opt(Time),
		reachable: union([bool(), nul()]),
	}),
);

export const TASK_CARD_LIMIT = 50;
export const ANSWER_PREVIEW_LENGTH = 500;

export const TaskCards = arr(
	obj({
		link: ThingId,
		task: Id,
		state: OutgoingTaskState,
		lastAnswer: opt(obj({ source: lit("another server"), text: str({ max: ANSWER_PREVIEW_LENGTH }) })),
	}),
	{ max: TASK_CARD_LIMIT },
);
