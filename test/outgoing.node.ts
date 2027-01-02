// Offers for the UI's clock hint and its forming state without a reachable peer.

import { DEFAULT_LIFE_DAYS, DEFAULT_LIMITS } from "../src/contract.ts";
import { makeOffer } from "../src/receiver/offer.ts";

export async function offlineOffer(
	pastDeadline: boolean,
	origins: readonly string[] = ["http://127.0.0.1:1"],
): Promise<string> {
	const { code, offer, privateKey } = makeOffer({
		receiver: "Offline test Pi",
		origins,
		limits: DEFAULT_LIMITS,
		lifeDays: DEFAULT_LIFE_DAYS,
		now: pastDeadline ? 0 : Date.now(),
	});
	offer.secret.fill(0);
	privateKey.fill(0);
	return code;
}
