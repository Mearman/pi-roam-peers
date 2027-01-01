import { Button, Stack } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import { TEXT_MAX_BYTES } from "../core/limits.ts";
import { messages } from "../messages.ts";

export type StartTask = (args: { task: string; text: string }, ctx: Context) => Promise<unknown>;
export type SendInput = (args: { task: string; input: string; text: string }, ctx: Context) => Promise<unknown>;

type Form = { start: StartTask } | { task: string; send: SendInput };

/** A person starts a task or adds input using the same form. */
export function TaskForm(form: Form) {
	const { t } = useMessages(messages);
	const [text, setText] = useState("");
	const action = useAction();
	const submitted = useRef<{ id: string; text: string } | undefined>(undefined);
	const tooLong = new TextEncoder().encode(text).length > TEXT_MAX_BYTES;
	const label = "start" in form ? t("taskText") : t("followUpText");
	const submit = "start" in form ? t("handOver") : t("sendFollowUp");
	return (
		<form
			onSubmit={async (event) => {
				event.preventDefault();
				if (text.trim().length === 0 || tooLong) return;
				// A retry of the same draft uses the same id if the previous answer did not arrive.
				const id = submitted.current?.text === text ? submitted.current.id : crypto.randomUUID();
				const call = await action.run((ctx) => {
					submitted.current = { id, text };
					return "start" in form
						? form.start({ task: id, text }, ctx)
						: form.send({ task: form.task, input: id, text }, ctx);
				});
				if (call.kind === "done") {
					submitted.current = undefined;
					setText("");
				}
			}}
		>
			<Stack gap="xSmall" align="start">
				<label>
					{label}
					<textarea
						value={text}
						onChange={(event) => setText(event.currentTarget.value)}
						readOnly={action.pending}
					/>
				</label>
				<Button type="submit" disabled={action.pending || tooLong || text.trim().length === 0}>
					{submit}
				</Button>
				<ErrorLine text={tooLong ? t("taskTextTooLong") : action.error} />
			</Stack>
		</form>
	);
}
