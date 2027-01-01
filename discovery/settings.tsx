import { Button, Input, Stack } from "@earendil-works/elanor-react";
import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useId, useState } from "react";
import { NameSchema } from "../core/limits.ts";
import { messages } from "../messages.ts";
import type { AnnouncingKind } from "./announcing-kind.ts";

/** State read by the peer discovery settings part. */
export const ANNOUNCING_READ = ["announcement", "lanAddressReady"] as const;

/** Sets the public name and enables or disables the greeting for this Pi. */
export function AnnouncingSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof AnnouncingKind, typeof ANNOUNCING_READ>) {
	const { t } = useMessages(messages);
	const { enabled, name } = held.data.announcement;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(manage);
	const nameId = useId();
	const [draft, setDraft] = useState<string>();
	const chosen = (draft ?? name).trim();
	const valid = checkValue(NameSchema, chosen) === undefined;
	if (!manage)
		return (
			<RowList>
				<ValueRow label={t("announce")} value={t(enabled ? "announceOn" : "announceOff")} />
			</RowList>
		);
	const save = async (on: boolean) => {
		const result = await action.run((ctx) =>
			manage.setAnnouncement({ enabled: on, name: on ? chosen : undefined }, ctx),
		);
		if (result.kind === "done" && on) setDraft(undefined);
	};
	return (
		<Stack align="stretch" gap="small">
			<label htmlFor={nameId}>
				{t("announcementName")}
				<Input
					id={nameId}
					value={draft ?? name}
					disabled={action.pending}
					onChange={(event) => setDraft(event.currentTarget.value)}
				/>
			</label>
			<RowList>
				<SwitchRow
					label={t("announce")}
					checked={enabled}
					disabled={action.pending || (!enabled && !valid)}
					onChange={(on) => void save(on)}
				/>
				{!held.data.lanAddressReady && <RowNote>{t("lanNeedsHttps")}</RowNote>}
			</RowList>
			{enabled && draft !== undefined && chosen !== name && (
				<Button disabled={!valid || action.pending} onClick={() => void save(true)}>
					{t("saveAnnouncementName")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
