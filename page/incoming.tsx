// Settings and the make form for a link into this Pi.

import { Button, Input, Stack } from "@earendil-works/elanor-react";
import type { PersonId } from "@earendil-works/pi-roam/v1";
import {
	type Access,
	ConfirmPopover,
	ErrorLine,
	type MakeProps,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useLinks,
	useMakeState,
	useMessages,
	usePerson,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { compile } from "@earendil-works/pi-schema";
import { useEffect, useState } from "react";
import {
	DEFAULT_LIFE_DAYS,
	DEFAULT_LIMITS,
	type IncomingKind,
	type IncomingLink,
	LifeDays,
	type Limits,
	Limits as LimitsSchema,
	MAX_LIFE_DAYS,
} from "../contract.ts";
import { INCOMING_END_KEYS, INCOMING_STATE_KEYS, messages } from "../messages.ts";
import { LimitFields, LimitValues, NumberField, when } from "./fields.tsx";

export const INCOMING_READ = ["link"] as const;
type Props = ThingSettingsProps<typeof IncomingKind, typeof INCOMING_READ>;
const CheckLimits = compile(LimitsSchema);
const CheckLife = compile(LifeDays);
type Manage = Access<typeof IncomingKind.contract, "manage">;

/** Gives Pi's make frame the requested limits and life, after validating both. */
export function IncomingMake({ blocked, onState, prefill }: MakeProps<{ limits: Limits; lifeDays: number }>) {
	const { t } = useMessages(messages);
	const [limits, setLimits] = useState(prefill?.limits ?? DEFAULT_LIMITS);
	const [count, setCount] = useState(String(limits.tasksAtOnce));
	const [days, setDays] = useState(String(prefill?.lifeDays ?? DEFAULT_LIFE_DAYS));
	useMakeState(onState, () => {
		const lifeDays = Number(days);
		const nextLimits = { ...limits, tasksAtOnce: Number(count) };
		if (!CheckLimits.check(nextLimits)) return { kind: "missing", line: t("invalidLimits") };
		if (!CheckLife.check(lifeDays)) return { kind: "missing", line: t("invalidLife", MAX_LIFE_DAYS) };
		return { kind: "ready", input: { limits: nextLimits, lifeDays } };
	}, [limits, count, days, t]);
	return (
		<Stack align="stretch" gap="small">
			<RowNote>{t("incomingWhat")}</RowNote>
			<RowNote>{t("incomingSafePlace")}</RowNote>
			<LimitFields limits={limits} count={count} onLimits={setLimits} onCount={setCount} disabled={blocked} />
			<NumberField label={t("lifeDays", MAX_LIFE_DAYS)} value={days} onChange={setDays} disabled={blocked} />
		</Stack>
	);
}

/** Shows the link's state and, with Manage, the acts available in that state. */
export function IncomingSettings(props: Props) {
	const { held, readOnly } = props;
	const link = held.data.link;
	const manage = readOnly ? undefined : held.can.manage;
	return (
		<Stack align="stretch" gap="small">
			<IncomingDetails link={link} showLimits={manage === undefined || link.state !== "in-use"} />
			{(link.state === "new" || link.state === "offered") && <OfferSettings link={link} manage={manage} />}
			{(link.state === "in-use" || link.state === "expired") && manage && (
				<IncomingEdits key={link.state} link={link} manage={manage} />
			)}
			{link.state === "ended" && manage && props.kept === null && (
				<RemoveEnded workspace={props.workspace} thing={props.thing} />
			)}
		</Stack>
	);
}

/** The receiver's current state, with peer claims and delivery facts identified in words. */
export function IncomingDetails({
	link,
	showLimits = true,
}: {
	readonly link: IncomingLink;
	readonly showLimits?: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<RowNote>{t(INCOMING_STATE_KEYS[link.state])}</RowNote>
			{"claimedName" in link && (
				<RowNote>
					<bdi>{t("claimedName", link.claimedName)}</bdi>
				</RowNote>
			)}
			{"person" in link && (
				<RowList>
					<ValueRow label={t("offeredBy")} value={<OfferedBy person={link.person} />} />
					{"expiresAt" in link && <ValueRow label={t("expiresAt")} value={when(link.expiresAt)} />}
					{"lastAskedAt" in link && link.lastAskedAt !== undefined && (
						<ValueRow label={t("lastAsked")} value={when(link.lastAskedAt)} />
					)}
				</RowList>
			)}
			{"limits" in link && showLimits && <LimitValues limits={link.limits} />}
			{link.state === "offered" && <RowNote>{t("lastsDays", link.lifeDays)}</RowNote>}
			{link.state === "ended" && (
				<>
					<RowNote>{t(INCOMING_END_KEYS[link.why])}</RowNote>
					<RowNote>{t(link.callerTold ? "callerTold" : "callerNotTold")}</RowNote>
				</>
			)}
		</>
	);
}

function OfferedBy({ person }: { readonly person: PersonId }) {
	const { t } = useMessages(messages);
	const owner = usePerson(person, ["info"]);
	return owner.kind === "ready" ? <bdi>{owner.held.data.info.name}</bdi> : t("unknownOfferer");
}

function OfferSettings({
	link,
	manage,
}: {
	readonly link: Extract<IncomingLink, { state: "new" | "offered" }>;
	readonly manage: Manage | undefined;
}) {
	return (
		<>
			{link.state === "offered" && <OfferCountdown endsAt={link.offerEndsAt} />}
			{manage && <OfferControls link={link} manage={manage} />}
		</>
	);
}

function OfferCountdown({ endsAt }: { readonly endsAt: number }) {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, []);
	const seconds = Math.max(0, Math.ceil((endsAt - now) / 1000));
	return <RowNote>{t("offerCountdown", Math.floor(seconds / 60), String(seconds % 60).padStart(2, "0"))}</RowNote>;
}

function OfferControls({
	link,
	manage,
}: {
	readonly link: Extract<IncomingLink, { state: "new" | "offered" }>;
	readonly manage: Manage;
}) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const [offer, setOffer] = useState<{ code: string; omittedAddresses: readonly string[] }>();
	const [copyError, setCopyError] = useState(false);
	const offered = link.state === "offered";
	useEffect(() => {
		if (!offered) {
			setOffer(undefined);
			setCopyError(false);
		}
	}, [offered]);
	const make = async () => {
		const result = await action.run((ctx) => manage.offer({}, ctx));
		if (result.kind === "done") setOffer(result.value);
	};
	return (
		<>
			{offered ? (
				<>
					{offer && (
						<>
							<Input
								ref={(field) => {
									field?.select();
								}}
								aria-label={t("offerCode")}
								value={offer.code}
								readOnly
								autoComplete="off"
								spellCheck={false}
								onFocus={(event) => event.currentTarget.select()}
							/>
							<Button
								onClick={() => {
									void navigator.clipboard.writeText(offer.code).then(
										() => setCopyError(false),
										() => setCopyError(true),
									);
								}}
							>
								{t("copyCode")}
							</Button>
							{offer.omittedAddresses.length > 0 && (
								<RowNote>{t("omittedAddresses", offer.omittedAddresses.join(", "))}</RowNote>
							)}
						</>
					)}
					<Button
						disabled={action.pending}
						onClick={() => {
							setOffer(undefined);
							void action.run((ctx) => manage.withdraw(ctx));
						}}
					>
						{t("withdrawOffer")}
					</Button>
				</>
			) : (
				<Button disabled={action.pending || offer !== undefined} onClick={() => void make()}>
					{t("makeOffer")}
				</Button>
			)}
			<ErrorLine text={copyError ? t("copyFailed") : action.error} />
		</>
	);
}

function IncomingEdits({
	link,
	manage,
}: {
	readonly link: Extract<IncomingLink, { state: "in-use" | "expired" }>;
	readonly manage: Manage;
}) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const [draft, setDraft] = useState<Limits>();
	const limits = draft ?? link.limits;
	const [count, setCount] = useState<string>();
	const [days, setDays] = useState(String(DEFAULT_LIFE_DAYS));
	const next = { ...limits, tasksAtOnce: count === undefined ? limits.tasksAtOnce : Number(count) };
	const lifeDays = Number(days);
	return (
		<>
			{link.state === "in-use" && (
				<>
					<LimitFields
						limits={limits}
						count={count ?? String(limits.tasksAtOnce)}
						onLimits={setDraft}
						onCount={setCount}
						disabled={action.pending}
					/>
					<Button
						disabled={action.pending || !CheckLimits.check(next) || (draft === undefined && count === undefined)}
						onClick={() => {
							void action
								.run((ctx) => manage.setLimits({ limits: next }, ctx))
								.then((result) => {
									if (result.kind === "done") {
										setDraft(undefined);
										setCount(undefined);
									}
								});
						}}
					>
						{t("saveLimits")}
					</Button>
				</>
			)}
			<NumberField
				label={t("expiryDays", MAX_LIFE_DAYS)}
				value={days}
				onChange={setDays}
				disabled={action.pending}
			/>
			<Button
				disabled={action.pending || !CheckLife.check(lifeDays)}
				onClick={() => void action.run((ctx) => manage.setExpiry({ lifeDays }, ctx))}
			>
				{t("setExpiry")}
			</Button>
			<ConfirmPopover
				trigger={
					<Button semantic="negative" disabled={action.pending}>
						{t("revokeOffer")}
					</Button>
				}
				title={t("revokeTitle")}
				text={t("revokeWarning")}
				act={t("confirmRevoke")}
				onConfirm={async (ctx) => {
					await manage.revoke(ctx);
				}}
			/>
			<ErrorLine text={action.error} />
		</>
	);
}

function RemoveEnded({ workspace, thing }: Pick<Props, "workspace" | "thing">) {
	const { t } = useMessages(messages);
	const place = useWorkspace(workspace, []);
	const links = useLinks();
	const move = place.kind === "ready" ? place.held.can.move : undefined;
	if (move === undefined) return null;
	return (
		<ConfirmPopover
			trigger={<Button semantic="negative">{t("removeEnded")}</Button>}
			title={t("removeEnded")}
			text={t("removeWarning")}
			act={t("confirmRemove")}
			onConfirm={async (ctx) => {
				await move.removeThing({ thing }, ctx);
				if (!ctx.abortSignal?.aborted) links.open({ kind: "workspace", workspace }, { kind: "settings" });
			}}
		/>
	);
}
