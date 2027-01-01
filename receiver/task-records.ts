import {
	arr,
	bool,
	int,
	lit,
	obj,
	oneOf,
	opt,
	PersonId,
	str,
	ThingId,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { RECORDED } from "../core/wire.ts";

const Failure = oneOf("no-session", "no-model", "error", "unclear");
const Stopper = oneOf("caller", "receiver");
const End = union([obj({ kind: lit("stopped"), by: Stopper }), obj({ kind: lit("failed"), reason: Failure })]);
const Input = { id: str(), text: str(), digest: str() };
const AnswerMarker = { answeredAt: opt(int()) };
const Reply = union([obj({ answer: str(), cut: bool() }), obj({ silent: lit(true) })]);

export const HeldInput = union([
	obj({ ...Input, phase: lit("held") }),
	obj({ ...Input, phase: lit("placing"), ...AnswerMarker }),
	obj({ ...Input, phase: lit("placed"), ...AnswerMarker }),
	obj({ ...Input, phase: lit("answered"), outcome: Reply }),
	obj({ ...Input, phase: oneOf("cut-short", "dropped") }),
]);

export const RefusedInput = obj({ digest: str(), reason: oneOf(...RECORDED) });

export const TaskMetadata = union([
	obj({
		kind: lit("task"),
		state: oneOf("accepted", "working", "answered", "failed", "stopped"),
		id: str(),
		crossed: int(),
		asker: str(),
		name: opt(str()),
		startDigest: str(),
		session: union([
			obj({ phase: lit("none") }),
			obj({ phase: lit("making") }),
			obj({ phase: lit("made"), id: str(), conversation: str() }),
		]),
		ending: opt(End),
		stopRecorded: bool(),
		stopHandedOn: opt(lit(true)),
		handedOn: obj({ pending: int(), left: arr(str()) }),
		awaitingSettlement: bool(),
	}),
	obj({ kind: lit("refused-start"), state: lit("refused"), id: str(), start: RefusedInput }),
	obj({ kind: lit("stopped-before-start"), state: lit("stopped"), id: str(), startDigest: opt(str()) }),
]);

export const LaneEvent = union([
	obj({ op: lit("making-session") }),
	obj({ op: lit("session-made"), session: str(), conversation: str() }),
	obj({ op: lit("placing"), input: str(), ...AnswerMarker }),
	obj({ op: lit("placed"), input: str() }),
	obj({
		op: lit("came-to-rest"),
		input: str(),
		outcome: union([
			obj({ kind: lit("answer"), text: str() }),
			obj({ kind: lit("no-reply") }),
			obj({ kind: lit("error"), reason: Failure }),
		]),
	}),
	obj({ op: lit("placement-unknown"), input: str() }),
	obj({ op: lit("failed"), reason: Failure }),
	obj({ op: lit("taken-over"), cause: lit("written"), unplaced: opt(str()) }),
	obj({ op: lit("taken-over"), cause: oneOf("stopped", "archived", "removed") }),
	obj({ op: lit("stop-done"), unplaced: opt(str()) }),
	obj({ op: lit("ended") }),
	obj({
		op: lit("handed-on"),
		tasks: arr(obj({ id: str(), outcome: union([oneOf("pending", "lost"), obj({ left: int() })]) })),
	}),
]);

export const TaskKeyFields = { thing: ThingId, task: str() };
export const TaskKey = obj(TaskKeyFields);
export const DeliveryState = obj({ generation: int(), held: arr(obj({ delivery: str(), input: str() })) });

export const LaneRow = obj({
	metadata: TaskMetadata,
	inputs: arr(HeldInput),
	place: WorkspaceId,
	person: PersonId,
	link: str(),
	name: str(),
	ended: bool(),
	delivery: DeliveryState,
});
