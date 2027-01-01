import { invalid } from "@earendil-works/pi-roam/v1";
import type { PublicAddress } from "@earendil-works/pi-roam/v1/server";
import { type Address, parseAddress } from "../core/address.ts";
import { randomBytes } from "../core/bytes.ts";
import { encodeCode, type Offer } from "../core/code.ts";
import { CoreError } from "../core/error.ts";
import { type Limits, MAX_ADDRESSES } from "../core/limits.ts";
import { makePairingKey } from "../core/pairing.ts";
import { VERSIONS } from "../core/wire.ts";

export const OFFER_LIFETIME_MS = 10 * 60 * 1000;
export const CONFIRM_LIFETIME_MS = 10 * 60 * 1000;

interface OfferDetails {
	readonly receiver: string;
	readonly origins: readonly string[];
	readonly limits: Limits;
	readonly lifeDays: number;
	readonly now: number;
}

/** Pi's public addresses in their preferred order, then its local listener. */
export function offerOrigins(addresses: readonly PublicAddress[], port: number): string[] {
	return [
		...new Set([
			...addresses.map((address) => (address.kind === "host" ? address.origin : address.base)),
			`http://127.0.0.1:${port}`,
		]),
	];
}

/** Makes an offer and fits the longest prefix of addresses its code can carry. */
export function makeOffer({ receiver, origins, limits, lifeDays, now }: OfferDetails) {
	const { publicKey, privateKey } = makePairingKey(randomBytes);
	const offer: Offer = {
		id: randomBytes(16),
		secret: randomBytes(32),
		key: publicKey,
		addresses: [],
		receiver,
		limits,
		lifeDays,
		versions: [...VERSIONS],
		codeExpiresAt: now + OFFER_LIFETIME_MS,
	};
	try {
		const addresses: Address[] = [];
		const omittedAddresses: string[] = [];
		let code: string | undefined;
		for (const [index, origin] of origins.entries()) {
			if (addresses.length >= MAX_ADDRESSES) {
				omittedAddresses.push(...origins.slice(index));
				break;
			}
			try {
				const address = parseAddress(origin);
				code = encodeCode({ ...offer, addresses: [...addresses, address] });
				addresses.push(address);
			} catch (error) {
				if (!(error instanceof CoreError)) throw error;
				if (error.code === "bad-code") {
					omittedAddresses.push(...origins.slice(index));
					break;
				}
				if (error.code !== "bad-address") throw error;
				omittedAddresses.push(origin);
			}
		}
		if (code === undefined)
			throw invalid("args", "The server name and at least one address must fit in the offer code");
		offer.addresses = addresses;
		return { offer, privateKey, code, omittedAddresses };
	} catch (error) {
		privateKey.fill(0);
		offer.secret.fill(0);
		throw error;
	}
}

type RedemptionOffer = Pick<Offer, "id" | "secret" | "key" | "receiver" | "limits" | "lifeDays">;

/** Supplies the fields the pairing code needs after publication. The addresses travel only in the code. */
export function redemptionOffer(details: RedemptionOffer, codeExpiresAt: number): Offer {
	const addresses: Address[] = [];
	return { ...details, addresses, codeExpiresAt, versions: [...VERSIONS] };
}
