import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import {
	type Context,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	reportError,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import type { PublicAddress } from "@earendil-works/pi-roam/v1/server";
import { AUTHORITATIVE_ANSWER, encode } from "dns-packet";
import { MAX_NAME_LENGTH } from "../core/limits.ts";
import { VERSIONS } from "../core/wire.ts";
import { peersPlugin } from "../plugin.ts";
import { type Candidate, type Source, Sources } from "./sources.ts";

const SERVICE = "_pi-peers._tcp.local";
const GROUP = "224.0.0.251";
const PORT = 5353;
const SOURCE = "lan";
const REPLY_INTERVAL_MS = 1_000;
const SEARCH_MS = 2 * REPLY_INTERVAL_MS;
const TTL = 120;
const MAX_DATAGRAM = 1_500;
const MAX_RECORDS = 32;
const MAX_ORIGINS = 48;
const MAX_RESULTS = 32;
const MAX_JUMPS = 16;
const DNS_HEADER = 12;
const IN = 1;
const PTR = 12;
const TXT = 16;
const SRV = 33;
const ANY = 255;
const query = encode({ type: "query", questions: [{ type: "PTR", name: SERVICE }] });
const decoder = new TextDecoder("utf-8", { fatal: true });
const ownInstances = new Set<string>();

type Announcement = { readonly origin: string; readonly name: string };
type Config = Announcement & { readonly enabled: boolean };
type Question = { readonly owner: string; readonly type: number };
type Details = { readonly origin?: string; readonly name?: string };
type Record = { readonly owner: string; readonly ttl: number } & (
	| { readonly type: typeof PTR; readonly instance: string }
	| { readonly type: typeof SRV; readonly target: string; readonly port: number }
	| { readonly type: typeof TXT; readonly details: Details }
);

/** A socket scoped to one search or announcement. `failure` settles on a receive-side error. */
export type OpenMulticast = (receive: (packet: Buffer) => void) => Promise<{
	send(packet: Buffer): Promise<void>;
	close(): Promise<void>;
	readonly failure: Promise<Error>;
}>;

/** Joins IPv4 mDNS. A caller can select a group and interface for a loopback-only integration test. */
export function multicastSocket({ group = GROUP, iface }: { group?: string; iface?: string } = {}): OpenMulticast {
	return async (receive) => {
		const socket = createSocket({ type: "udp4", reuseAddr: true });
		const failure = Promise.withResolvers<Error>();
		socket.on("error", failure.resolve);
		socket.on("message", receive);
		const close = () => new Promise<void>((resolve) => socket.close(resolve));
		try {
			const listening = once(socket, "listening");
			socket.bind(PORT);
			await listening;
			socket.addMembership(group, iface);
			if (iface !== undefined) socket.setMulticastInterface(iface);
			socket.setMulticastTTL(255);
		} catch (error) {
			await close();
			throw error;
		}
		return {
			failure: failure.promise,
			close,
			send: (packet) =>
				new Promise<void>((resolve, reject) =>
					socket.send(packet, PORT, group, (error) => (error === null ? resolve() : reject(error))),
				),
		};
	};
}

function readName(packet: Buffer, start: number): { value: string; end: number } {
	const labels: string[] = [];
	let at = start;
	let end = start;
	let previous = start;
	let length = 1;
	let jumps = 0;
	for (;;) {
		const label = packet.readUInt8(at++);
		if (label === 0) return { value: labels.join(".").toLowerCase(), end: jumps === 0 ? at : end };
		if (label >= 0xc0) {
			const next = ((label & 0x3f) << 8) | packet.readUInt8(at++);
			if (next < DNS_HEADER || next >= previous || ++jumps > MAX_JUMPS) throw new RangeError("DNS pointer");
			if (jumps === 1) end = at;
			at = previous = next;
			continue;
		}
		length += label + 1;
		if (label > 63 || length > 255 || at + label > packet.length) throw new RangeError("DNS name length");
		const value = decoder.decode(packet.subarray(at, at + label));
		if (value.includes(".")) throw new RangeError("DNS label separator");
		labels.push(value);
		at += label;
	}
}

function readTxt(packet: Buffer, start: number, end: number): Details {
	const fields = new Map<string, Buffer>();
	for (let at = start; at < end; ) {
		const length = packet.readUInt8(at++);
		if (at + length > end) throw new RangeError("DNS TXT length");
		const item = packet.subarray(at, at + length);
		const separator = item.indexOf(0x3d);
		if (separator > 0) {
			const key = item.subarray(0, separator).toString("latin1").toLowerCase();
			if (!fields.has(key)) fields.set(key, item.subarray(separator + 1));
		}
		at += length;
	}
	const origin = fields.get("origin");
	const name = fields.get("name");
	const continuation = fields.get("name2");
	return {
		origin: origin === undefined ? undefined : decoder.decode(origin),
		name:
			name === undefined
				? undefined
				: decoder.decode(continuation === undefined ? name : Buffer.concat([name, continuation])),
	};
}

function readDatagram(packet: Buffer): { response: boolean; questions: Question[]; records: Record[] } | undefined {
	if (packet.length < DNS_HEADER || packet.length > MAX_DATAGRAM) return undefined;
	const flags = packet.readUInt16BE(2);
	if (packet.readUInt16BE(0) !== 0 || (flags & 0x7a0f) !== 0) return undefined;
	const questionCount = packet.readUInt16BE(4);
	const answerCount = packet.readUInt16BE(6);
	const authorityCount = packet.readUInt16BE(8);
	const recordCount = answerCount + authorityCount + packet.readUInt16BE(10);
	if (questionCount + recordCount > MAX_RECORDS) return undefined;
	const questions: Question[] = [];
	const records: Record[] = [];
	let at = DNS_HEADER;
	try {
		for (let index = 0; index < questionCount; index++) {
			const { value: owner, end } = readName(packet, at);
			const type = packet.readUInt16BE(end);
			if ((packet.readUInt16BE(end + 2) & 0x7fff) === IN) questions.push({ owner, type });
			at = end + 4;
		}
		for (let index = 0; index < recordCount; index++) {
			const { value: owner, end } = readName(packet, at);
			const type = packet.readUInt16BE(end);
			const klass = packet.readUInt16BE(end + 2) & 0x7fff;
			const ttl = packet.readUInt32BE(end + 4);
			const start = end + 10;
			at = start + packet.readUInt16BE(end + 8);
			if (at > packet.length) return undefined;
			if (klass !== IN || (index >= answerCount && index < answerCount + authorityCount)) continue;
			if (type === PTR) {
				const target = readName(packet, start);
				if (target.end !== at) return undefined;
				records.push({ type, owner, ttl, instance: target.value });
			} else if (type === SRV) {
				if (at - start < 7) return undefined;
				const target = readName(packet, start + 6);
				if (target.end !== at) return undefined;
				records.push({ type, owner, ttl, target: target.value, port: packet.readUInt16BE(start + 4) });
			} else if (type === TXT) {
				records.push({ type, owner, ttl, details: readTxt(packet, start, at) });
			}
		}
	} catch (error) {
		if (error instanceof RangeError || error instanceof TypeError) return undefined;
		throw error;
	}
	return at === packet.length ? { response: (flags & 0x8000) !== 0, questions, records } : undefined;
}

function httpsOrigin(text: string): URL | undefined {
	if (text.length > MAX_NAME_LENGTH || !URL.canParse(text)) return undefined;
	const url = new URL(text);
	const domain = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)*[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
	if (url.protocol !== "https:" || url.origin !== text || url.port === "0") return undefined;
	// The domain format excludes bracketed IPv6 literals. URL canonicalises IPv4 before the literal check.
	const { hostname } = url;
	if (!domain.test(hostname) || isIP(hostname) || hostname === "localhost" || hostname.endsWith(".localhost"))
		return undefined;
	return url;
}

/** The first configured HTTPS host Pi publishes, if its origin fits the search result contract. */
export function lanOrigin(addresses: readonly PublicAddress[]): string {
	const host = addresses.find((address) => address.kind === "host");
	return host !== undefined && httpsOrigin(host.origin) !== undefined ? host.origin : "";
}

function portOf(url: URL): number {
	return url.port === "" ? 443 : Number(url.port);
}

function instanceOf(name: string): boolean {
	const suffix = `.${SERVICE}`;
	const label = name.slice(0, -suffix.length);
	return name.endsWith(suffix) && label !== "" && !label.includes(".");
}

type Seen = { ptr?: number; srv?: Extract<Record, { type: typeof SRV }>; txt?: Extract<Record, { type: typeof TXT }> };
type LanCandidate = Extract<Candidate, { readonly address: string }>;
type Browse = {
	readonly incomplete: Map<string, Seen>;
	readonly complete: Map<string, { records: Seen; entry: LanCandidate }>;
	readonly origins: Set<string>;
};

function remember(packet: Buffer, { incomplete, complete, origins }: Browse): void {
	const message = readDatagram(packet);
	if (!message?.response) return;
	const updates = new Map<string, Seen>();
	for (const record of message.records) {
		if (record.type === PTR && record.owner !== SERVICE) continue;
		const instance = record.type === PTR ? record.instance : record.owner;
		if (!instanceOf(instance) || ownInstances.has(instance)) continue;
		const details = updates.get(instance) ?? incomplete.get(instance) ?? complete.get(instance)?.records;
		if (details === undefined && record.ttl === 0) continue;
		const found = details ?? {};
		if (record.type === PTR) found.ptr = record.ttl;
		else if (record.type === SRV) found.srv = record;
		else found.txt = record;
		updates.set(instance, found);
	}
	for (const [instance, records] of updates) {
		const previous = complete.get(instance)?.entry.address;
		const entry = candidate(records);
		if (previous !== undefined && previous !== entry?.address) {
			complete.delete(instance);
			origins.delete(previous);
		}
		incomplete.delete(instance);
		if (entry === undefined) {
			incomplete.set(instance, records);
		} else if (entry.address === previous || (complete.size < MAX_ORIGINS && !origins.has(entry.address))) {
			complete.set(instance, { records, entry });
			origins.add(entry.address);
		}
	}
	// An unfinished announcement cannot take a slot away from a valid origin.
	for (const instance of incomplete.keys()) {
		if (incomplete.size <= MAX_RECORDS) break;
		incomplete.delete(instance);
	}
}

function candidate({ ptr, srv, txt }: Seen): LanCandidate | undefined {
	if (!ptr || !srv?.ttl || !txt?.ttl) return undefined;
	const { origin, name } = txt.details;
	if (!origin || !name) return undefined;
	const url = httpsOrigin(origin);
	if (url === undefined || srv.target !== url.hostname || srv.port !== portOf(url)) return undefined;
	return { source: SOURCE, name, address: url.origin };
}

/** A visit-scoped source that sends only a DNS-SD question and yields unverified HTTPS suggestions. */
export function lanSource(open = multicastSocket(), duration = SEARCH_MS): Source {
	return {
		name: SOURCE,
		title: "Local network",
		maxCandidates: MAX_RESULTS,
		async *search({ signal }) {
			signal.throwIfAborted();
			const browse: Browse = { incomplete: new Map(), complete: new Map(), origins: new Set() };
			const socket = await open((packet) => remember(packet, browse));
			const wait = new AbortController();
			const listening = AbortSignal.any([signal, wait.signal]);
			const questionFor = async (ms: number) => {
				signal.throwIfAborted();
				await socket.send(query);
				const reason = await Promise.race([socket.failure, delay(ms, undefined, { signal: listening })]);
				if (reason !== undefined) throw reason;
			};
			try {
				const first = Math.min(duration, REPLY_INTERVAL_MS);
				await questionFor(first);
				// A peer can have answered another browse just before this socket joined the group.
				if (first < duration) await questionFor(duration - first);
			} finally {
				wait.abort();
				await socket.close();
			}
			for (const { entry } of browse.complete.values()) {
				signal.throwIfAborted();
				yield entry;
			}
		},
	};
}

function announcementPacket({ name, origin }: Announcement, target: URL, instance: string, ttl: number): Buffer {
	const prefix = "name=";
	const bytes = Buffer.from(name);
	const capacity = 255 - prefix.length;
	const txt = [
		Buffer.from(`origin=${origin}`),
		Buffer.from(`versions=${VERSIONS.join(",")}`),
		Buffer.concat([Buffer.from(prefix), bytes.subarray(0, capacity)]),
	];
	if (bytes.length > capacity) txt.push(Buffer.concat([Buffer.from("name2="), bytes.subarray(capacity)]));
	return encode({
		type: "response",
		flags: AUTHORITATIVE_ANSWER,
		answers: [{ type: "PTR", name: SERVICE, data: instance, ttl }],
		additionals: [
			{ type: "SRV", name: instance, data: { port: portOf(target), target: target.hostname }, ttl, flush: true },
			{ type: "TXT", name: instance, data: txt, ttl, flush: true },
		],
	});
}

/** Announces one HTTPS endpoint until aborted, replying only to its service and instance, then sends a goodbye. */
export async function announceLan(config: Announcement, signal: AbortSignal, open = multicastSocket()): Promise<void> {
	const target = httpsOrigin(config.origin);
	if (signal.aborted || target === undefined) return;
	const instance = `${randomUUID()}.${SERVICE}`;
	const reply = announcementPacket(config, target, instance, TTL);
	const goodbye = announcementPacket(config, target, instance, 0);
	const failedSend = Promise.withResolvers<unknown>();
	let respond: (() => void) | undefined;
	let lastReply = -Infinity;
	const socket = await open((packet) => {
		if (respond === undefined || signal.aborted || performance.now() - lastReply < REPLY_INTERVAL_MS) return;
		const message = readDatagram(packet);
		if (
			message?.response === false &&
			message.questions.some(
				({ owner, type }) =>
					(owner === SERVICE && (type === PTR || type === ANY)) ||
					(owner === instance && (type === SRV || type === TXT || type === ANY)),
			)
		) {
			lastReply = performance.now();
			respond();
		}
	});
	let advertised = false;
	ownInstances.add(instance);
	const stopped = Promise.withResolvers<void>();
	const stop = () => stopped.resolve();
	try {
		if (signal.aborted) return;
		signal.addEventListener("abort", stop, { once: true });
		await socket.send(reply);
		advertised = true;
		respond = () => {
			void socket.send(reply).catch(failedSend.resolve);
		};
		const failure = await Promise.race([stopped.promise, failedSend.promise, socket.failure]);
		if (failure !== undefined) throw failure;
	} finally {
		signal.removeEventListener("abort", stop);
		try {
			if (advertised) await socket.send(goodbye);
		} finally {
			ownInstances.delete(instance);
			await socket.close();
		}
	}
}

/** Replaces an announcement when its opt-in, public name or HTTPS endpoint changes. */
export async function followLanAnnouncement(
	config: Watchable<Config>,
	context: Context,
	open: OpenMulticast,
): Promise<void> {
	const watch = await config.watch(context);
	let controller: AbortController | undefined;
	let running: Promise<void> | undefined;
	let current: Config | undefined;
	const update = async (next?: Config) => {
		if (
			next &&
			current &&
			next.enabled === current.enabled &&
			next.origin === current.origin &&
			next.name === current.name
		)
			return;
		current = next;
		controller?.abort();
		await running;
		if (!next?.enabled || !next.origin || context.abortSignal?.aborted) return;
		controller = new AbortController();
		running = announceLan(next, controller.signal, open).catch((error: unknown) =>
			reportError("peers: LAN announcement", error, context),
		);
	};
	let updating = update(watch.value);
	try {
		watch.start(async (change) => {
			updating = update(change.kind === "value" ? change.value : undefined);
			await updating;
		});
		await watch.closed;
	} finally {
		await updating;
		await update();
	}
}

/** Adds LAN browsing to the discovery registry without opening a socket. */
export function serveLanSource(host: FacetHost<PiRoamPrincipal>, open: OpenMulticast): void {
	contribute(host, peersPlugin.id("lan-discovery"), (self) => {
		self.contribute(Sources, [lanSource(open)]);
	});
}
