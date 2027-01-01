// Fields and read-only terms common to the two link Settings.

import { Input } from "@earendil-works/elanor-react";
import { RowList, SwitchRow, useMessages, ValueRow } from "@earendil-works/pi-roam/v1/web";
import { useId } from "react";
import type { Limits } from "../contract.ts";
import { messages } from "../messages.ts";

/** A labelled integer field with the range checked by the owning form. */
export function NumberField({
	label,
	value,
	onChange,
	disabled,
}: {
	readonly label: string;
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly disabled: boolean;
}) {
	const id = useId();
	return (
		<div>
			<label htmlFor={id}>{label}</label>
			<Input
				id={id}
				type="number"
				inputMode="numeric"
				value={value}
				onChange={(event) => onChange(event.currentTarget.value)}
				disabled={disabled}
			/>
		</div>
	);
}

/** The limits currently offered or in force. */
export function LimitValues({ limits }: { readonly limits: Limits }) {
	const { t } = useMessages(messages);
	return (
		<RowList>
			<ValueRow label={t("followUps")} value={t(limits.followUps ? "allowed" : "disallowed")} />
			<ValueRow label={t("tasksAtOnce")} value={String(limits.tasksAtOnce)} />
			<ValueRow label={t("onward")} value={t(limits.onward ? "allowed" : "disallowed")} />
		</RowList>
	);
}

/** Editable limits, keeping the task count as typed until the form validates it. */
export function LimitFields({
	limits,
	count,
	onLimits,
	onCount,
	disabled,
}: {
	readonly limits: Limits;
	readonly count: string;
	readonly onLimits: (limits: Limits) => void;
	readonly onCount: (count: string) => void;
	readonly disabled: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<RowList>
				<SwitchRow
					label={t("followUps")}
					checked={limits.followUps}
					onChange={(followUps) => onLimits({ ...limits, followUps })}
					disabled={disabled}
				/>
				<SwitchRow
					label={t("onward")}
					checked={limits.onward}
					onChange={(onward) => onLimits({ ...limits, onward })}
					disabled={disabled}
				/>
			</RowList>
			<NumberField label={t("tasksAtOnce")} value={count} onChange={onCount} disabled={disabled} />
		</>
	);
}

/** A server timestamp as a local date and time. */
export function when(time: number): string {
	return new Date(time).toLocaleString(document.documentElement.lang || undefined);
}
