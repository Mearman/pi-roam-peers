// The one error `core/` throws. Its text is fixed per code: what was refused may be a secret or come from another server.

/** What was wrong. */
export type CoreErrorCode = "bad-encoding" | "bad-address" | "bad-code" | "code-version" | "bad-message" | "not-ours";

const MESSAGES: Record<CoreErrorCode, string> = {
	"bad-encoding": "not base64url of the expected length",
	"bad-address": "not an address a link may use",
	"bad-code": "not an offer code",
	"code-version": "an offer code of another version",
	"bad-message": "not a message of the protocol",
	"not-ours": "not ours",
};

/** A refusal by `core/`. It carries no cause, so nothing of the input travels with it. */
export class CoreError extends Error {
	readonly code: CoreErrorCode;

	constructor(code: CoreErrorCode) {
		super(MESSAGES[code]);
		this.name = "CoreError";
		this.code = code;
	}
}
