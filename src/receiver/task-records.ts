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
const Input = { id: str(), digest: str() };
const AnswerMarker = { answeredAt: opt(int()) };
/** The body of an answered input, including a run that wrote no reply. */
export const InputReply = union([obj({ answer: str(), cut: bool() }), obj({ silent: lit(true) })]);

const LegacyInputFields = { id: str(), text: str(), digest: str() };
/** The combined input row kept in stores written before input bodies moved. */
export const LegacyInput = union([
	obj({ ...LegacyInputFields, phase: lit("held") }),
	obj({ ...LegacyInputFields, phase: lit("placing"), ...AnswerMarker }),
	obj({ ...LegacyInputFields, phase: lit("placed"), ...AnswerMarker }),
	obj({ ...LegacyInputFields, phase: lit("answered"), outcome: InputReply }),
	obj({ ...LegacyInputFields, phase: oneOf("cut-short", "dropped") }),
]);

/** The durable phase and replay fingerprint, with the answer marker for an in-flight input. */
export const InputState = union([
	obj({ ...Input, phase: lit("held") }),
	obj({ ...Input, phase: lit("placing"), ...AnswerMarker }),
	obj({ ...Input, phase: lit("placed"), ...AnswerMarker }),
	obj({ ...Input, phase: lit("answered") }),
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
	inputs: arr(InputState),
	place: WorkspaceId,
	person: PersonId,
	ended: bool(),
	delivery: DeliveryState,
});

/** The selected input body and its origin, supplied only while the placement intent is current. */
export const Placement = obj({ text: str(), link: str() });
