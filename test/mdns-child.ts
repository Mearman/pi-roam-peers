import { announceLan, lanSource, multicastSocket, type OpenMulticast } from "../src/discovery/mdns.ts";

const open = multicastSocket({ group: "239.255.39.31", iface: "127.0.0.1" });
const state = new AbortController();
process.once("disconnect", () => state.abort());
const ready = Promise.withResolvers<void>();
const announce: OpenMulticast = async (receive) => {
	const socket = await open(receive);
	return {
		...socket,
		async send(packet) {
			await socket.send(packet);
			ready.resolve();
		},
	};
};

const server = announceLan({ origin: "https://child.example", name: "Child Pi" }, state.signal, announce);
try {
	await Promise.race([ready.promise, server]);
} catch (error) {
	if (
		!(
			error instanceof Error &&
			"code" in error &&
			typeof error.code === "string" &&
			["EACCES", "EADDRINUSE", "EADDRNOTAVAIL", "ENODEV", "ENETUNREACH", "ENOPROTOOPT", "EPERM"].includes(error.code)
		)
	)
		throw error;
	process.send?.({ refused: `Loopback multicast unavailable (${error.code})` });
	process.disconnect();
}

if (!state.signal.aborted && process.connected) {
	const results = [];
	const source = lanSource(async (receive) => {
		const socket = await open(receive);
		process.send?.("ready");
		return socket;
	});
	for await (const candidate of source.search({ signal: state.signal })) results.push(candidate);
	process.send?.(results);
	await server;
}
