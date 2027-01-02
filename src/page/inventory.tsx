// Resolving the live inventory through Pi supplies the names and current places and omits deleted links.

import {
	RowList,
	RowNote,
	type ThingSettingsProps,
	useLinks,
	useMessages,
	useTargetNames,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { LinkInventoryKind } from "../contract.ts";
import {
	INCOMING_END_KEYS,
	INCOMING_STATE_KEYS,
	messages,
	OUTGOING_END_KEYS,
	OUTGOING_STATE_KEYS,
} from "../messages.ts";

export const INVENTORY_READ = ["incoming", "outgoing"] as const;

/** Shows each link's own Settings address, current state and end reason, where available. */
export function LinkInventory({ held }: ThingSettingsProps<typeof LinkInventoryKind, typeof INVENTORY_READ>) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const rows = [
		...held.data.incoming.rows.map(({ thing, state, why }) => ({
			thing,
			direction: t("kindIncoming"),
			state: t(INCOMING_STATE_KEYS[state]),
			reason: why === undefined ? undefined : t(INCOMING_END_KEYS[why]),
		})),
		...held.data.outgoing.rows.map(({ thing, state, why }) => ({
			thing,
			direction: t("kindOutgoing"),
			state: t(OUTGOING_STATE_KEYS[state]),
			reason: why === undefined ? undefined : t(OUTGOING_END_KEYS[why]),
		})),
	];
	const { things, loading: thingsLoading } = useTargetNames({ things: rows.map(({ thing }) => thing) });
	const { workspaces, loading: placesLoading } = useTargetNames({
		workspaces: [...things.values()].map(({ workspace }) => workspace),
	});
	if (thingsLoading || placesLoading) return null;
	if (things.size === 0) return <RowNote>{t("noPeerLinks")}</RowNote>;
	return (
		<RowList>
			{rows.map(({ thing, direction, state, reason }) => {
				const target = things.get(thing);
				if (target === undefined) return null;
				const place = workspaces.get(target.workspace);
				return (
					<ValueRow
						key={thing}
						href={links.href({ kind: "thing", thing, workspace: target.workspace }, { kind: "settings" })}
						label={<bdi>{target.name}</bdi>}
						description={
							<>
								<bdi>{place?.name}</bdi> · {direction}
							</>
						}
						value={
							reason === undefined ? (
								state
							) : (
								<>
									{state} · {reason}
								</>
							)
						}
					/>
				);
			})}
		</RowList>
	);
}
