// The plugin on the server: its kinds and HTTP routes.

import { randomUUID } from "node:crypto";
import {
	allow,
	constant,
	contribute,
	defineFacet,
	deny,
	type FacetHost,
	type FacetSelf,
	type PiRoamPrincipal,
	reportWarning,
	type StoreSelf,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, serveRequestTypes } from "@earendil-works/pi-roam/v1/server";
import { servePeerDelivery } from "./caller/deliver.ts";
import { serveOutgoingKind } from "./caller/outgoing-kind.ts";
import { OutgoingStore } from "./caller/store.ts";
import { RestoreGate } from "./contract.ts";
import { serveDiscovery } from "./discovery/index.ts";
import { multicastSocket, type OpenMulticast } from "./discovery/mdns.ts";
import { askOwners, RecordsNotice, restoreNoticeKey } from "./notices.ts";
import { serveLinkInventory } from "./page/inventory.server.ts";
import { peersPlugin } from "./plugin.ts";
import { serveIncomingKind } from "./receiver/incoming-kind.ts";
import { afterStartup } from "./receiver/mark.ts";
import { serveReceiverRequests } from "./receiver/requests.ts";
import { serveReceiverRoute } from "./receiver/route.ts";
import { IncomingStore, serveIncomingStore } from "./receiver/store.ts";
import { serveToolsKind } from "./tools/kind.ts";

/** Serves the peer kinds and checks the marks in the host's data directory before doing any peer work. */
export function servePeers(
	host: FacetHost<PiRoamPrincipal>,
	self: FacetSelf,
	dataDirectory: (restore: StoreSelf<PiRoamPrincipal>) => () => string = (restore) => {
		const runtime = restore.registry(ServerRuntime);
		return () => runtime.value.dataDir;
	},
	multicast: OpenMulticast = multicastSocket(),
): void {
	serveDiscovery(host, multicast);
	serveRequestTypes(self, [RecordsNotice]);
	const ready = Promise.withResolvers<void>();
	const onward = serveOutgoingKind(host, ready.promise);
	const receiver = serveReceiverRequests(host, serveReceiverRoute(host), undefined, onward);
	serveIncomingStore(host, receiver.ended, ready.promise);
	host.serve(
		RestoreGate,
		(_params, _principal, { session }, self) => {
			const store = self.get(IncomingStore, {});
			return { blocked: (ctx) => store.restoredSession({ session }, ctx) };
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker"
						? allow({ session: principal.session })
						: deny("A session worker is required"),
				),
		},
	);
	serveIncomingKind(host, receiver.stop);
	contribute(host, peersPlugin.id("restore-check"), (self) => {
		const dataDir = dataDirectory(self);
		const notice = Promise.withResolvers<ThingId[]>();
		const incoming = self.get(IncomingStore, {});
		const outgoing = self.get(OutgoingStore, {});
		self.onLive(async (ctx) => {
			const directory = { dataDir: dataDir() };
			const previous = await Promise.all([
				incoming.checkRestore(directory, ctx),
				outgoing.checkRestore(directory, ctx),
			]);
			const restored = previous.some((check) => check.restored);
			const resume = previous.find((check) => check.resume !== undefined)?.resume;
			// Work after that restore means both sides had finished it. A newly missing file starts another restore.
			const resumed =
				resume !== undefined && !previous.some(({ noticeId, advanced }) => noticeId === resume && advanced);
			const id = restored ? (resumed ? resume : randomUUID()) : undefined;
			const received = await incoming.recordRestore({ id }, ctx);
			const sent = await outgoing.recordRestore({ id }, ctx);
			// Keep the old marks until both stores have recorded the ends. Either old mark makes an interrupted restore run again.
			await Promise.all([incoming.flushRestore(ctx), outgoing.flushRestore(ctx)]);
			await incoming.stopRestored(ctx);
			const links = [...received, ...sent];
			if (restored && links.length > 0) reportWarning(restoreText(links.length), ctx);
			notice.resolve(links);
			ready.resolve();
		});
		self.onLive(async (ctx) => {
			const links = await afterStartup(notice.promise, ctx);
			if (links.length > 0) await askOwners(restoreNoticeKey(links), restoreText(links.length), links, ctx);
		});
	});
	servePeerDelivery(host);
	serveToolsKind(host);
	serveLinkInventory(host);
}

function restoreText(count: number): string {
	const subject = count === 1 ? "1 Linked Pis link ended" : `${count} Linked Pis links ended`;
	return `${subject} because this server's records were put back from a copy.`;
}

export default defineFacet(servePeers);
