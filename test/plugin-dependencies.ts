import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The folders, relative to the repository, of the packages `npm install --omit=dev` puts there. */
export async function dependencies(root: string): Promise<readonly string[]> {
	const lock: unknown = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
	if (typeof lock !== "object" || lock === null || !("packages" in lock) || typeof lock.packages !== "object") {
		throw new Error("no packages in package-lock.json");
	}
	return Object.entries(lock.packages ?? {}).flatMap(([path, entry]: [string, unknown]) =>
		path === "" || (typeof entry === "object" && entry !== null && "dev" in entry && entry.dev === true)
			? []
			: [path],
	);
}
