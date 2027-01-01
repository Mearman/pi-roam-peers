import { Button, Input, Stack } from "@earendil-works/elanor-react";
import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	RowList,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { NameSchema } from "../core/limits.ts";
import { messages } from "../messages.ts";
import type { AnnouncingKind } from "./announcing-kind.ts";

export const ANNOUNCING_READ = ["announcement"] as const;

/** Sets the public name and enables or disables the greeting for this Pi. */
export function AnnouncingSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof AnnouncingKind, typeof ANNOUNCING_READ>) {
	const { t } = useMessages(messages);
	const { enabled, name } = held.data.announcement;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(manage);
	const [draft, setDraft] = useState<string>();
	const chosen = (draft ?? name).trim();
	const valid = checkValue(NameSchema, chosen) === undefined;
	if (!manage)
		return (
			<RowList>
				<ValueRow label={t("announce")} value={t(enabled ? "announceOn" : "announceOff")} />
			</RowList>
		);
	return (
		<Stack align="stretch" gap="small">
			<Input
				aria-label={t("announcementName")}
				value={draft ?? name}
				disabled={action.pending}
				onChange={(event) => setDraft(event.currentTarget.value)}
			/>
			<RowList>
				<SwitchRow
					label={t("announce")}
					checked={enabled}
					disabled={action.pending || (!enabled && !valid)}
					onChange={(on) =>
						void action.run((ctx) => manage.setAnnouncement({ enabled: on, name: on ? chosen : undefined }, ctx))
					}
				/>
			</RowList>
			{enabled && draft !== undefined && chosen !== name && (
				<Button
					disabled={!valid || action.pending}
					onClick={() => void action.run((ctx) => manage.setAnnouncement({ enabled: true, name: chosen }, ctx))}
				>
					{t("saveAnnouncementName")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
