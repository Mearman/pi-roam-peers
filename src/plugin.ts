// The maker of the plugin's names, each `<name>.<short>`. A module that imports nothing of the plugin's, so every file declaring a name imports it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of the plugin's names. */
export const peersPlugin = plugin("mearman.peers");
