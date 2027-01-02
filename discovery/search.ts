import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { parseAddress } from "../core/address.ts";
import { CoreError } from "../core/error.ts";
import { MAX_NAME_LENGTH, VersionsSchema } from "../core/limits.ts";
import { HELLO_PATH, type SearchResults } from "./contract.ts";
import { type Source, SourceUnavailable } from "./sources.ts";

const SEARCH_MS = 15_000;
const GREETING_MS = 2_000;
const GREETING_BYTES = 2 * 1024;
const GREETING_CONCURRENCY = 8;
const Greeting = compile(obj({ name: str({ minLength: 1 }), versions: VersionsSchema }));

// Remove line separators and directional controls as well as control characters, so claims stay on their own line.
function text(value: string): string {
	return [...value.replace(/[\p{General_Category=Control}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, "").trim()]
		.slice(0, MAX_NAME_LENGTH)
		.join("");
}

function originOf(address: string): string | undefined {
	try {
		const { origin } = parseAddress(address);
		// Truncating an origin can produce a different host or port.
		return origin.length <= MAX_NAME_LENGTH ? origin : undefined;
	} catch (error) {
		if (!(error instanceof CoreError && error.code === "bad-address")) throw error;
		return undefined;
	}
}

async function greet(origin: string, search: AbortSignal): Promise<string | undefined> {
	const connection = new AbortController();
	const signal = AbortSignal.any([search, connection.signal, AbortSignal.timeout(GREETING_MS)]);
	try {
		const response = await fetch(origin + HELLO_PATH, {
			method: "GET",
			redirect: "error",
			credentials: "omit",
			signal,
		});
		if (response.status !== 200 || response.body === null) return undefined;
		const reader = response.body.getReader();
		const decoder = new TextDecoder("utf-8", { fatal: true });
		let bytes = 0;
		let body = "";
		for (;;) {
			const part = await reader.read();
			if (part.done) break;
			bytes += part.value.byteLength;
			if (bytes > GREETING_BYTES) return undefined;
			body += decoder.decode(part.value, { stream: true });
		}
		const value: unknown = JSON.parse(body + decoder.decode());
		if (!Greeting.check(value)) return undefined;
		const name = text(value.name);
		return name === "" ? undefined : name;
	} catch (error) {
		if (!(error instanceof TypeError || error instanceof SyntaxError || signal.aborted)) throw error;
		return undefined;
	} finally {
		connection.abort();
	}
}

/** Searches each source independently, returning only suggestions and source status. Cancelling the visit aborts the run. */
export async function searchPeers(sources: readonly Source[], visit?: AbortSignal): Promise<SearchResults> {
	const timeout = AbortSignal.timeout(SEARCH_MS);
	const signal = visit === undefined ? timeout : AbortSignal.any([visit, timeout]);
	const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
	signal.throwIfAborted();
	const results = await Promise.all(
		sources.map(async (source) => {
			const nameOfSource = text(source.name);
			const title = text(source.title);
			const candidates: SearchResults["candidates"] = [];
			const listed = new Map<string, SearchResults["listed"][number]>();
			const seen = new Set<string>();
			const pending: SearchResults["candidates"] = [];
			const greetBatch = async () => {
				await Promise.all(
					pending.splice(0).map(async (found) => {
						const name = await greet(found.address, signal);
						signal.throwIfAborted();
						if (name !== undefined) {
							found.name = name;
							found.greeted = true;
						}
					}),
				);
			};
			const scan = async () => {
				try {
					for await (const candidate of source.search({ signal })) {
						signal.throwIfAborted();
						if ("id" in candidate) {
							const id = text(candidate.id);
							if (!listed.has(id))
								listed.set(id, { source: nameOfSource, title, name: text(candidate.name), id });
							continue;
						}
						const address = originOf(candidate.address);
						if (address === undefined || seen.has(address)) continue;
						seen.add(address);
						const found = {
							source: nameOfSource,
							title,
							address,
							name: text(candidate.name),
							greeted: false,
						};
						candidates.push(found);
						pending.push(found);
						if (pending.length === GREETING_CONCURRENCY) await greetBatch();
					}
				} finally {
					if (!signal.aborted && pending.length > 0) await greetBatch();
				}
			};
			const failures: SearchResults["failures"] = [];
			try {
				await awaitWithContext(scan(), context);
			} catch (error) {
				visit?.throwIfAborted();
				const reason = timeout.aborted ? "timed-out" : error instanceof SourceUnavailable ? error.reason : "failed";
				failures.push({ source: nameOfSource, title, reason });
			}
			return {
				candidates: candidates.sort(greetedFirst).slice(0, source.maxCandidates),
				listed: [...listed.values()],
				failures,
			};
		}),
	);
	return {
		candidates: results.flatMap(({ candidates }) => candidates).sort(greetedFirst),
		listed: results.flatMap(({ listed }) => listed),
		failures: results.flatMap(({ failures }) => failures),
	};
}

function greetedFirst(a: SearchResults["candidates"][number], b: SearchResults["candidates"][number]): number {
	return Number(b.greeted) - Number(a.greeted);
}
