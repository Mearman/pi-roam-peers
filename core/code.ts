// The offer code: `pirp1.` and base64url of the offer as JSON. It holds the secret, so nothing here repeats it.

import { arr, compile, obj, str } from "@earendil-works/pi-schema";
import { type Address, parseAddress } from "./address.ts";
import { fromBase64url, toBase64url } from "./bytes.ts";
import { CoreError } from "./error.ts";
import {
	isHighestFirst,
	LifeDaysSchema,
	type Limits,
	LimitsSchema,
	MAX_ADDRESSES,
	MAX_CODE_LENGTH,
	NameSchema,
	TimeSchema,
	VersionsSchema,
} from "./limits.ts";

/** The receiver's one-time invitation to form a link. */
export interface Offer {
	/** 16 bytes. */
	id: Uint8Array;
	/** 32 random bytes. */
	secret: Uint8Array;
	/** The receiver's 32-byte X25519 public key, made for this offer. */
	key: Uint8Array;
	/** 1 to 8. */
	addresses: Address[];
	/** The receiver's name for itself, as `NameSchema` bounds it. */
	receiver: string;
	limits: Limits;
	/** How long the link will last, 1 to 365 days. */
	lifeDays: number;
	/** The protocol versions the receiver speaks: 1 to 20, highest first. */
	versions: number[];
	/** When the code stops working, in milliseconds since 1970 by the receiver's clock. */
	codeExpiresAt: number;
}

const PREFIX = "pirp1.";
const ANY_VERSION = /^pirp\d+\./;

const Payload = compile(
	obj({
		i: str(),
		s: str(),
		k: str(),
		a: arr(str(), { minItems: 1, maxItems: MAX_ADDRESSES }),
		n: NameSchema,
		l: LimitsSchema,
		d: LifeDaysSchema,
		v: VersionsSchema,
		c: TimeSchema,
	}),
);

/** The code for `offer`. Throws `CoreError("bad-code")` for an offer whose code `decodeCode` would refuse, so one with a field out of bounds or too long for a code. */
export function encodeCode(offer: Offer): string {
	const payload = {
		i: toBase64url(offer.id),
		s: toBase64url(offer.secret),
		k: toBase64url(offer.key),
		a: offer.addresses.map((address) => address.origin),
		n: offer.receiver,
		l: offer.limits,
		d: offer.lifeDays,
		v: offer.versions,
		c: offer.codeExpiresAt,
	};
	const code = PREFIX + toBase64url(new TextEncoder().encode(JSON.stringify(payload)));
	decodeCode(code);
	return code;
}

/**
 * The offer `text` carries, white space around it ignored. It does not judge `codeExpiresAt`: only the receiver's clock does.
 *
 * Throws `CoreError("code-version")` for a code of another version, and `CoreError("bad-code")` for anything else that is not a code of at most 4,000 characters.
 */
export function decodeCode(text: string): Offer {
	const code = text.trim();
	if (code.length > MAX_CODE_LENGTH) throw new CoreError("bad-code");
	if (!code.startsWith(PREFIX)) throw new CoreError(ANY_VERSION.test(code) ? "code-version" : "bad-code");
	try {
		const bytes = fromBase64url(code.slice(PREFIX.length));
		const payload: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
		if (!Payload.check(payload) || !isHighestFirst(payload.v)) {
			throw new CoreError("bad-code");
		}
		return {
			id: fromBase64url(payload.i, 16),
			secret: fromBase64url(payload.s, 32),
			key: fromBase64url(payload.k, 32),
			addresses: payload.a.map(parseAddress),
			receiver: payload.n,
			limits: payload.l,
			lifeDays: payload.d,
			versions: payload.v,
			codeExpiresAt: payload.c,
		};
	} catch {
		// Whatever failed, its error can quote the code, so none of it is passed on.
		throw new CoreError("bad-code");
	}
}
