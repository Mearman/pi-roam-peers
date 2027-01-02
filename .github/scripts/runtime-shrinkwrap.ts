import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import lock from "../../package-lock.json" with { type: "json" };

/** Write the publishable npm lock to a packaging directory that has no shrinkwrap yet. */
export async function writeRuntimeShrinkwrap(directory: string): Promise<void> {
	const { name, version, license, dependencies, engines } = lock.packages[""];
	const packages = Object.entries(lock.packages).filter(
		([path, entry]) => path !== "" && !("dev" in entry && entry.dev) && !("peer" in entry && entry.peer),
	);
	const shrinkwrap = {
		name,
		version,
		lockfileVersion: lock.lockfileVersion,
		requires: lock.requires,
		packages: {
			"": { name, version, license, dependencies, engines },
			...Object.fromEntries(packages),
		},
	};
	await writeFile(join(directory, "npm-shrinkwrap.json"), `${JSON.stringify(shrinkwrap, null, "\t")}\n`, {
		flag: "wx",
	});
}

if (import.meta.main) await writeRuntimeShrinkwrap(process.cwd());
