import { randomUUID } from "node:crypto";
import { open, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	arr,
	bool,
	type Context,
	int,
	json,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	reportError,
	type Static,
	type StoreSelf,
	str,
	ThingId,
	type Tx,
} from "@earendil-works/pi-roam/v1";
import { compile } from "@earendil-works/pi-schema";
import { peersPlugin } from "../plugin.ts";

const Mark = obj({ name: str({ min: 1 }), count: int({ min: 1, max: Number.MAX_SAFE_INTEGER }) });
type Mark = Static<typeof Mark>;
const valid = compile(Mark);
const Notice = obj({ id: str(), links: arr(ThingId), from: opt(Mark) });
const check = obj({ restored: bool(), resume: opt(str()), noticeId: opt(str()), advanced: bool() });
const key = { key: "store" };
const Marks = peersPlugin.table("restore-mark", {
	version: 1,
	columns: { key: str(), name: str(), count: int(), notice: opt(json(Notice, { version: 1 })) },
	key: ["key"],
});

/** The file lives outside the stores that Pi backs up. */
export const MARK_FILES = { incoming: "incoming.mark", outgoing: "outgoing.mark" } as const;

export const restoreMembers = {
	checkRestore: method(obj({ dataDir: str() }), check),
	recordRestore: method(obj({ id: opt(str()) }), arr(ThingId)),
	flushRestore: method(),
};

/** Reads the private file. Only an absent file counts as a missing mark. */
export async function readMark(path: string): Promise<Mark | undefined> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
		throw error;
	}
	const value: unknown = JSON.parse(text);
	if (!valid.check(value)) throw new Error("The Linked Pis restore mark is invalid");
	return value;
}

/** A commit can leave the file behind. Only a restore can leave the store behind it. */
export function restored(store: Mark | undefined, file: Mark | undefined): boolean {
	if (file === undefined) return store !== undefined;
	return store === undefined || store.name !== file.name || store.count < file.count;
}

/** The single writer for a store identity. Calls join any write that will cover their count. */
export class MarkFile {
	readonly #path: string;
	#current?: Mark;
	#target?: Mark;
	#writing?: Promise<void>;
	#writes = 0;

	constructor(path: string, file?: Mark) {
		this.#path = path;
		this.#current = file;
	}

	get writes(): number {
		return this.#writes;
	}

	async settled(mark: Mark): Promise<void> {
		if (this.#target?.name !== mark.name || this.#target.count < mark.count) this.#target = mark;
		while (this.#current?.name !== mark.name || this.#current.count < mark.count) {
			this.#writing ??= this.#flush().finally(() => {
				this.#writing = undefined;
			});
			await this.#writing;
		}
	}

	async #flush(): Promise<void> {
		const mark = this.#target;
		if (mark === undefined) throw new Error("No Linked Pis mark was scheduled");
		const path = `${this.#path}.next`;
		const file = await open(path, "w", 0o600);
		try {
			await file.writeFile(JSON.stringify({ name: mark.name, count: mark.count }));
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(path, this.#path);
		const directory = await open(dirname(this.#path), "r");
		try {
			await directory.sync();
		} finally {
			await directory.close();
		}
		this.#current = mark;
		this.#writes++;
	}
}

type Store = StoreSelf<PiRoamPrincipal>;
type Operation<T> = (tx: Tx) => T | Promise<T>;

/** Holds a call for the startup decision until its own scope ends. */
export async function afterStartup<T>(ready: Promise<T>, ctx: Context): Promise<T> {
	const signal = ctx.abortSignal;
	if (signal === undefined) return ready;
	signal.throwIfAborted();
	const ended = Promise.withResolvers<never>();
	const abort = () => ended.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	try {
		return await Promise.race([ready, ended.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

/** Marks the single owner's table commits and waits for durability before returning their results. */
export function markTransactions(self: Store, kind: keyof typeof MARK_FILES, ready: Promise<void>) {
	const marks = self.table(Marks);
	let path: string;
	let external: Mark | undefined;
	let file: MarkFile;

	function checked(ctx: Context): Promise<void> {
		return afterStartup(ready, ctx);
	}

	async function settle(mark: Mark, ctx: Context): Promise<void> {
		try {
			await file.settled(mark);
		} catch (error) {
			reportError("mearman.peers: cannot write the restore mark", error, ctx);
			throw error;
		}
	}

	async function transaction<T>(operation: Operation<T>, ctx: Context, changed: (result: T) => boolean): Promise<T> {
		await checked(ctx);
		const { result, mark } = await self.tx(async (tx) => {
			const previous = await tx.get(marks, key);
			if (previous === undefined) throw new Error("The Linked Pis store has no restore mark");
			const result = await operation(tx);
			if (!changed(result)) return { result, mark: previous };
			const mark = { ...previous, count: previous.count + 1 };
			tx.put(marks, mark);
			return { result, mark };
		}, ctx);
		await settle(mark, ctx);
		return result;
	}

	return {
		checked,
		read: <T>(operation: Operation<T>, ctx: Context) => transaction(operation, ctx, () => false),
		write: <T>(operation: Operation<T>, ctx: Context, changed: (result: T) => boolean = () => true) =>
			transaction(operation, ctx, changed),
		async check(dataDir: string, ctx: Context): Promise<Static<typeof check>> {
			path = join(dataDir, MARK_FILES[kind]);
			external = await readMark(path);
			const row = await self.tx((tx) => tx.get(marks, key), ctx);
			const changed = restored(row, external);
			const notice = row?.notice;
			const from = notice?.from;
			const sameSource = from?.name === external?.name && from?.count === external?.count;
			return {
				restored: changed,
				resume: changed && row?.count === 1 && sameSource ? notice?.id : undefined,
				noticeId: notice?.id,
				advanced: row !== undefined && row.count > 1,
			};
		},
		async record(id: string | undefined, end: (tx: Tx) => Promise<ThingId[]>, ctx: Context): Promise<ThingId[]> {
			return self.tx(async (tx) => {
				const row = await tx.get(marks, key);
				if (row !== undefined && (id === undefined || (row.count === 1 && row.notice?.id === id))) {
					return row.notice?.links ?? [];
				}
				const links = id === undefined ? [] : await end(tx);
				const from = external;
				tx.put(marks, {
					...key,
					name: randomUUID(),
					count: 1,
					notice: id === undefined ? undefined : { id, links, from },
				});
				return links;
			}, ctx);
		},
		async flush(ctx: Context): Promise<null> {
			const mark = await self.tx((tx) => tx.get(marks, key), ctx);
			if (mark === undefined) throw new Error("The Linked Pis store has no restore mark");
			file = new MarkFile(path, external);
			await settle(mark, ctx);
			return null;
		},
	};
}

export type MarkTransactions = ReturnType<typeof markTransactions>;
