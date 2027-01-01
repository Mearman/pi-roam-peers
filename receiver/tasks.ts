import type { ThingId, Tx } from "@earendil-works/pi-roam/v1";

/** Records the receiver's stops for unfinished tasks in the link's ending transaction. */
export const stopTasks: (tx: Tx, thing: ThingId) => void | Promise<void> = () => {};
