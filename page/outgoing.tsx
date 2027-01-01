// Settings for a link from this Pi to another server.

import { Button, Input, Stack, TextArea } from "@earendil-works/elanor-react";
import { checkValue, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	type Access,
	ConfirmPopover,
	ErrorLine,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import {
	Addresses,
	Code,
	type OfferPreview,
	type OutgoingKind,
	type OutgoingLink,
	type ReachFailure,
	type Terms,
} from "../contract.ts";
import { parseAddress } from "../core/address.ts";
import { CoreError } from "../core/error.ts";
import { MAX_ADDRESSES } from "../core/limits.ts";
import type { SearchResults } from "../discovery/contract.ts";
import {
	messages,
	OUTGOING_END_KEYS,
	OUTGOING_FAILURE_KEYS,
	OUTGOING_STATE_KEYS,
	REACHABILITY_KEYS,
} from "../messages.ts";
import { LimitValues, when } from "./fields.tsx";

export const OUTGOING_READ = ["link", "agentsMayUse"] as const;
type Props = ThingSettingsProps<typeof OutgoingKind, typeof OUTGOING_READ>;
type Manage = Access<typeof OutgoingKind.contract, "manage">;

/** Shows the caller's view of the link and the controls a manager can use. */
export function OutgoingSettings({ held, readOnly, thing }: Props) {
	const { t } = useMessages(messages);
	const { link, agentsMayUse } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(manage);
	return (
		<Stack align="stretch" gap="small">
			<OutgoingDetails link={link} />
			{manage && (
				<RowList>
					<SwitchRow
						label={t("agentsMayUse")}
						checked={agentsMayUse}
						disabled={action.pending}
						onChange={(allowed) => void action.run((ctx) => manage.setAgentsMayUse({ allowed }, ctx))}
					/>
				</RowList>
			)}
			{manage && (link.state === "new" || link.state === "failed") && (
				<CodeEntry key={`${thing}-${link.state}`} manage={manage} />
			)}
			{manage && (link.state === "in-use" || link.state === "expired") && (
				<>
					<AddressEdit key={thing} addresses={link.addresses} manage={manage} />
					<ConfirmPopover
						trigger={
							<Button semantic="negative" disabled={action.pending}>
								{t("closeLink")}
							</Button>
						}
						title={t("closeTitle")}
						text={t("closeWarning")}
						act={t("confirmClose")}
						onConfirm={async (ctx) => {
							await manage.close(ctx);
						}}
					/>
				</>
			)}
			{manage && link.state === "forming" && (
				<Button disabled={action.pending} onClick={() => void action.run((ctx) => manage.close(ctx))}>
					{t("giveUpLink")}
				</Button>
			)}
			{manage && link.state === "closing" && (
				<Button disabled={action.pending} onClick={() => void action.run((ctx) => manage.giveUp(ctx))}>
					{t("giveUpLink")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}

/** The public facts of any outgoing state, with the peer's name marked as its claim. */
export function OutgoingDetails({ link }: { readonly link: OutgoingLink }) {
	const { t } = useMessages(messages);
	const expiryPassed = usePastDeadline(link.state === "in-use" ? link.expiresAt : undefined);
	return (
		<>
			<RowNote>{t(expiryPassed ? "outgoingKnownExpiry" : OUTGOING_STATE_KEYS[link.state])}</RowNote>
			{"why" in link && <RowNote>{t(OUTGOING_END_KEYS[link.why])}</RowNote>}
			{link.state === "closed" && !link.confirmed && <RowNote>{t("outgoingGivenUp")}</RowNote>}
			{link.state === "failed" && <RowNote>{t(OUTGOING_FAILURE_KEYS[link.reason])}</RowNote>}
			{"claimedName" in link && <ReceiverTerms terms={link} />}
			{"expiresAt" in link && link.expiresAt !== undefined ? (
				<RowList>
					<ValueRow label={t("expiresAt")} value={when(link.expiresAt)} />
				</RowList>
			) : (
				"lifeDays" in link && <RowNote>{t("lastsDays", link.lifeDays)}</RowNote>
			)}
			{"lastAnswerAt" in link && link.lastAnswerAt !== undefined && (
				<RowList>
					<ValueRow label={t("lastAnswer")} value={when(link.lastAnswerAt)} />
				</RowList>
			)}
			{"reachability" in link && <Reachability latest={link.reachability} />}
		</>
	);
}

function Reachability({ latest }: { readonly latest: ReachFailure | { readonly reason: "reachable" } }) {
	const { t } = useMessages(messages);
	return (
		<RowNote>
			{latest.reason === "other-version"
				? t("otherVersion", latest.versions.join(", "))
				: t(REACHABILITY_KEYS[latest.reason])}
		</RowNote>
	);
}

function ReceiverTerms({ terms }: { readonly terms: Pick<Terms, "claimedName" | "limits" | "addresses"> }) {
	const { t } = useMessages(messages);
	return (
		<>
			<RowNote>
				<bdi>{t("claimedName", terms.claimedName)}</bdi>
			</RowNote>
			<LimitValues limits={terms.limits} />
			<RowHeading>{t("peerAddresses")}</RowHeading>
			<ul style={{ overflowWrap: "anywhere" }}>
				{terms.addresses.map((address) => (
					<li key={address}>
						<bdi>{address}</bdi>
					</li>
				))}
			</ul>
		</>
	);
}

function usePastDeadline(at: number | undefined): boolean {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (at === undefined) return;
		let timer: number | undefined;
		const update = () => {
			const current = Date.now();
			setNow(current);
			// Long link lives can exceed the browser's signed 32-bit timeout.
			if (at > current) timer = window.setTimeout(update, Math.min(at - current, 2_147_483_647));
		};
		update();
		return () => window.clearTimeout(timer);
	}, [at]);
	return at !== undefined && now >= at;
}

function DeadlineNote({ at, text }: { readonly at: number; readonly text: string }) {
	return usePastDeadline(at) ? <RowNote>{text}</RowNote> : null;
}

const SOURCE_FAILURE_KEYS = {
	failed: "sourceFailed",
	"timed-out": "sourceTimedOut",
	"not-installed": "sourceNotInstalled",
	"not-running": "sourceNotRunning",
	"signed-out": "sourceSignedOut",
	"not-offered": "sourceNotOffered",
	unreachable: "sourceUnreachable",
} as const;

function PeerSearch({
	manage,
	choose,
	disabled,
}: {
	readonly manage: Manage;
	readonly choose: (address: string) => void;
	readonly disabled: boolean;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(manage);
	const [open, setOpen] = useState(false);
	const [results, setResults] = useState<SearchResults>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		if (!open) return;
		const search = new AbortController();
		void overlap((ctx) => manage.searchPeers({}, withAbortSignal(search.signal, ctx))).then((result) => {
			if (search.signal.aborted) return;
			if (result.kind === "done") setResults(result.value);
			else setError(result.error);
		});
		return () => search.abort();
	}, [open, overlap, manage]);
	const close = () => {
		setOpen(false);
		setResults(undefined);
		setError(undefined);
	};
	if (!open)
		return (
			<Button disabled={disabled} onClick={() => setOpen(true)}>
				{t("findPeers")}
			</Button>
		);
	return (
		<>
			<Button onClick={close}>{t("closeSearch")}</Button>
			{results === undefined && error === undefined && <RowNote>{t("searchingPeers")}</RowNote>}
			{results?.failures.map(({ source, title, reason }) => (
				<ErrorLine key={source} text={t(SOURCE_FAILURE_KEYS[reason], title)} />
			))}
			{results && results.candidates.length === 0 && results.listed.length === 0 && (
				<RowNote>{t("noPeers")}</RowNote>
			)}
			{results && (results.candidates.length > 0 || results.listed.length > 0) && (
				<ul style={{ overflowWrap: "anywhere" }}>
					{results.candidates.map(({ source, title, address, name, greeted }) => (
						<li key={JSON.stringify([source, address])}>
							<Button
								disabled={disabled}
								onClick={() => {
									choose(address);
									close();
								}}
							>
								<bdi>{name || address}</bdi>
							</Button>
							<RowNote>
								<bdi>{address}</bdi> · <bdi>{title}</bdi> · {t(greeted ? "greeted" : "notGreeted")}
							</RowNote>
						</li>
					))}
					{results.listed.map(({ source, title, name, id }) => (
						<li key={JSON.stringify([source, id])}>
							<bdi>{name || t("unnamedPeer")}</bdi>
							<RowNote>
								<bdi>{title}</bdi> · {t("directAddressNeeded")}
							</RowNote>
						</li>
					))}
				</ul>
			)}
			<ErrorLine text={error} />
		</>
	);
}

function CodeEntry({ manage }: { readonly manage: Manage }) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const [text, setText] = useState("");
	const [preview, setPreview] = useState<OfferPreview>();
	const [invalid, setInvalid] = useState(false);
	const [redeemed, setRedeemed] = useState(false);
	const [addressText, setAddress] = useState("");
	const code = text.trim();
	const inputAddress = addressText.trim();
	let address: string | undefined;
	let invalidAddress = false;
	if (inputAddress !== "") {
		try {
			address = parseAddress(inputAddress).origin;
		} catch (error) {
			if (!(error instanceof CoreError && error.code === "bad-address")) throw error;
			invalidAddress = true;
		}
	}
	const replace =
		address !== undefined && preview?.addresses.length === MAX_ADDRESSES && !preview.addresses.includes(address);
	const lastAddress = replace ? preview?.addresses.at(-1) : undefined;
	const read = async () => {
		const invalid = checkValue(Code, code) !== undefined;
		setInvalid(invalid);
		if (invalid) return;
		const result = await action.run((ctx) => manage.readCode({ code }, ctx));
		if (result.kind === "done") setPreview(result.value);
	};
	const redeem = async (replaceLast: boolean) => {
		setText("");
		setPreview(undefined);
		const result = await action.run((ctx) =>
			manage.redeem(
				{ code, ...(address === undefined ? {} : { address }), ...(replaceLast ? { replaceLast } : {}) },
				ctx,
			),
		);
		if (result.kind === "done") setRedeemed(true);
	};
	return (
		<>
			<Input
				aria-label={t("pasteCode")}
				autoComplete="off"
				spellCheck={false}
				value={text}
				disabled={action.pending || redeemed}
				onChange={(event) => {
					setText(event.currentTarget.value);
					setPreview(undefined);
					setInvalid(false);
				}}
			/>
			<Input
				aria-label={t("additionalAddress")}
				placeholder={t("additionalAddress")}
				autoComplete="off"
				spellCheck={false}
				value={addressText}
				disabled={action.pending || redeemed}
				onChange={(event) => setAddress(event.currentTarget.value)}
			/>
			<PeerSearch manage={manage} choose={setAddress} disabled={action.pending || redeemed} />
			<Button
				disabled={action.pending || redeemed || code === "" || preview !== undefined}
				onClick={() => void read()}
			>
				{t("readCode")}
			</Button>
			{preview && (
				<>
					<ReceiverTerms terms={preview} />
					<RowNote>{t("lastsDays", preview.lifeDays)}</RowNote>
					<DeadlineNote at={preview.codeExpiresAt} text={t("oldCode")} />
					{lastAddress !== undefined && (
						<RowNote>
							<bdi>{t("addressesFull", lastAddress)}</bdi>
						</RowNote>
					)}
					<Button disabled={action.pending || invalidAddress} onClick={() => void redeem(replace)}>
						{t(replace ? "formAndReplace" : "formLink")}
					</Button>
				</>
			)}
			<ErrorLine text={invalidAddress ? t("badAdditionalAddress") : undefined} />
			<ErrorLine text={invalid ? t("badCode") : action.error} />
		</>
	);
}

function AddressEdit({ addresses, manage }: { readonly addresses: readonly string[]; readonly manage: Manage }) {
	const { t } = useMessages(messages);
	const action = useAction(manage);
	const [draft, setDraft] = useState<string>();
	const next = draft
		?.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	return (
		<>
			<TextArea
				aria-label={t("addressesOnePerLine")}
				value={draft ?? addresses.join("\n")}
				disabled={action.pending}
				onChange={(event) => setDraft(event.currentTarget.value)}
			/>
			<PeerSearch
				manage={manage}
				disabled={action.pending}
				choose={(address) => {
					const current = next ?? addresses;
					if (!current.includes(address)) setDraft([...current, address].join("\n"));
				}}
			/>
			{next !== undefined && next.length > MAX_ADDRESSES && <RowNote>{t("tooManyAddresses")}</RowNote>}
			<Button
				disabled={action.pending || checkValue(Addresses, next) !== undefined}
				onClick={() => {
					if (next === undefined || checkValue(Addresses, next) !== undefined) return;
					void action
						.run((ctx) => manage.setAddresses({ addresses: next }, ctx))
						.then((result) => {
							if (result.kind === "done") setDraft(undefined);
						});
				}}
			>
				{t("saveAddresses")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}
