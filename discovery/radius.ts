import {
	BACKGROUND_CONTEXT,
	checkValue,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { RadiusServerId } from "@earendil-works/pi-roam/v1/radius";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { RadiusAccess, type RadiusAccessValue } from "@earendil-works/pi-roam/v1/server/radius";
import { arr, bool, compile, obj, opt, str } from "@earendil-works/pi-schema";
import { peersPlugin } from "../plugin.ts";
import { type Source, Sources, SourceUnavailable } from "./sources.ts";

const LIST_PATH = "/v1/pi/servers?kind=pi";
const Listing = compile(
	obj(
		{
			servers: arr(
				obj(
					{
						serverId: str(),
						kind: str(),
						name: opt(str()),
						organization: obj({ id: str() }, { open: true }),
						shared: opt(bool()),
					},
					{ open: true },
				),
			),
		},
		{ open: true },
	),
);
const Refusal = compile(obj({ error: str() }, { open: true }));

/** Adds Radius discovery even when the optional Radius plugin is absent. */
export function serveRadius(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, peersPlugin.id("radius-source"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(Sources, [radiusSource(() => runtime.value.host.usableRegistry(RadiusAccess))]);
	});
}

/** Lists Pi names using the current server-side Radius sign-in. An absent registry means Radius is not offered. */
export function radiusSource(readAccess: () => { readonly value: RadiusAccessValue | undefined } | undefined): Source {
	return {
		name: "radius",
		title: "Radius",
		async *search({ signal }) {
			const registry = readAccess();
			if (registry === undefined) throw new SourceUnavailable("not-offered");
			const access = registry.value;
			if (access === undefined) throw new SourceUnavailable("signed-out");

			let listing: unknown;
			try {
				const bearer = await access.token(withAbortSignal(signal, BACKGROUND_CONTEXT));
				signal.throwIfAborted();
				if (readAccess()?.value !== access) throw new SourceUnavailable("signed-out");
				const response = await fetch(new URL(LIST_PATH, access.gateway), {
					method: "GET",
					headers: { accept: "application/json", authorization: `Bearer ${bearer}` },
					credentials: "omit",
					redirect: "error",
					signal,
				});
				if (!response.ok) {
					if (response.status === 404) {
						const refusal: unknown = await response.json();
						if (Refusal.check(refusal) && refusal.error === "pi_shell_not_enabled")
							throw new SourceUnavailable("not-offered");
					} else {
						await response.body?.cancel();
					}
					throw new SourceUnavailable("unreachable");
				}
				listing = await response.json();
			} catch (error) {
				signal.throwIfAborted();
				// The gateway can echo credentials in its answers and failures.
				throw error instanceof SourceUnavailable ? error : new SourceUnavailable("unreachable");
			}
			if (readAccess()?.value !== access) throw new SourceUnavailable("signed-out");
			if (!Listing.check(listing)) throw new SourceUnavailable("unreachable");
			for (const pi of listing.servers) {
				signal.throwIfAborted();
				if (pi.kind !== "pi" || (pi.shared !== true && pi.organization.id !== access.organization)) continue;
				if (checkValue(RadiusServerId, pi.serverId) !== undefined) continue;
				yield { source: "radius", name: pi.name ?? "", id: pi.serverId };
			}
		},
	};
}
