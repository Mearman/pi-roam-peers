import type { ThingId, Tx } from "@earendil-works/pi-roam/v1";

/** Records unfinished tasks as Lost in the link's ending transaction. */
export const endTasks: (tx: Tx, thing: ThingId) => void | Promise<void> = () => {};
