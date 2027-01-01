import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { serveHello } from "./hello.ts";
import { serveLanSource } from "./mdns.ts";
import { serveRadius } from "./radius.ts";
import { serveSources } from "./sources.ts";
import { serveTailnet } from "./tailnet.ts";

/** Serves the discovery source registry and greeting. */
export function serveDiscovery(host: FacetHost<PiRoamPrincipal>): void {
	serveSources(host);
	serveLanSource(host);
	serveHello(host);
	serveRadius(host);
	serveTailnet(host);
}
