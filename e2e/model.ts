// A scripted model on loopback that speaks streamed OpenAI chat completions, so a test says what an agent answers and when.

import { createServer, type ServerResponse } from "node:http";

/** What one request asked. */
export type ModelRequest = {
	/** The text of the last user message, its sender block included; empty for a request without one. */
	readonly text: string;
	/** The last text part of that message: the words sent, without what Pi puts before them. */
	readonly said: string;
	/** The names of the tools offered. */
	readonly tools: readonly string[];
	/** The content of the tool results that follow the last user message. */
	readonly results: readonly string[];
};

export type ScriptedModel = {
	/** The `baseUrl` of a provider that uses this model. */
	readonly baseUrl: string;
	/** Answers every request, waiting or to come, whose text holds `HOLD:<word>`. */
	release(word: string): void;
	requests(): readonly ModelRequest[];
	close(): Promise<void>;
};

/** How many of the last characters of the words sent the default answer repeats. */
const ECHOED = 40;

/**
 * Starts the model. The default answer is `DONE <the last 40 characters of the words last sent>`. A text holding `CALL:<JSON string>` is answered with a `codemode` call of that code first, and with the default answer once its result is there. A text holding `HOLD:<word>` is answered only after `release(word)`. `HOLD-RESULT:<word>` only holds the answer after the tool result.
 */
export async function scriptedModel(): Promise<ScriptedModel> {
	const requests: ModelRequest[] = [];
	const released = new Set<string>();
	const waiting = new Map<string, (() => void)[]>();
	let calls = 0;

	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const asked = read(Buffer.concat(chunks).toString("utf8"));
			requests.push(asked);
			const answer = (): void => {
				// The asker may be gone: a server killed while its request was held.
				if (response.destroyed) return;
				const code = /CALL:("(?:[^"\\]|\\.)*")/.exec(asked.text)?.[1];
				if (code !== undefined && asked.results.length === 0) {
					calls += 1;
					const source: unknown = JSON.parse(code);
					stream(response, {
						tool_calls: [
							{
								index: 0,
								id: `call_${calls}`,
								type: "function",
								function: { name: "codemode", arguments: JSON.stringify({ code: source }) },
							},
						],
					});
				} else {
					stream(response, { content: `DONE ${asked.said.slice(-ECHOED)}` });
				}
			};
			const word =
				/HOLD:(\w+)/.exec(asked.text)?.[1] ??
				(asked.results.length > 0 ? /HOLD-RESULT:(\w+)/.exec(asked.text)?.[1] : undefined);
			if (word === undefined || released.has(word)) answer();
			else waiting.set(word, [...(waiting.get(word) ?? []), answer]);
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("the scripted model has no port");

	return {
		baseUrl: `http://127.0.0.1:${address.port}/v1`,
		release(word) {
			released.add(word);
			for (const answer of waiting.get(word) ?? []) answer();
			waiting.delete(word);
		},
		requests: () => [...requests],
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}

function read(body: string): ModelRequest {
	const parsed: unknown = JSON.parse(body);
	if (typeof parsed !== "object" || parsed === null || !("messages" in parsed) || !Array.isArray(parsed.messages)) {
		throw new Error(`not a chat completions request: ${body}`);
	}
	const messages: unknown[] = parsed.messages;
	const roles = messages.map((message) =>
		typeof message === "object" && message !== null && "role" in message ? message.role : undefined,
	);
	const last = roles.lastIndexOf("user");
	const tools = "tools" in parsed && Array.isArray(parsed.tools) ? parsed.tools : [];
	return {
		text: last === -1 ? "" : textsOf(messages[last]).join(""),
		said: last === -1 ? "" : (textsOf(messages[last]).at(-1) ?? ""),
		tools: tools.map(toolName),
		results: messages
			.filter((_, index) => index > last && roles[index] === "tool")
			.map((message) => textsOf(message).join("")),
	};
}

/** A message's texts: its content as a string, or the text of each of its text parts. */
function textsOf(message: unknown): readonly string[] {
	if (typeof message !== "object" || message === null || !("content" in message)) return [];
	const { content } = message;
	if (typeof content === "string") return [content];
	if (!Array.isArray(content)) return [];
	return content.flatMap((part: unknown) =>
		typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? [part.text] : [],
	);
}

function toolName(tool: unknown): string {
	if (
		typeof tool === "object" &&
		tool !== null &&
		"function" in tool &&
		typeof tool.function === "object" &&
		tool.function !== null &&
		"name" in tool.function &&
		typeof tool.function.name === "string"
	) {
		return tool.function.name;
	}
	throw new Error(`a tool without a name: ${JSON.stringify(tool)}`);
}

/** Sends one whole answer as server-sent events. */
function stream(response: ServerResponse, delta: { content: string } | { tool_calls: readonly unknown[] }): void {
	const chunk = (choice: object, extra: object = {}): string =>
		`data: ${JSON.stringify({
			id: "scripted",
			object: "chat.completion.chunk",
			created: 0,
			model: "scripted-model",
			choices: [{ index: 0, ...choice }],
			...extra,
		})}\n\n`;
	response.writeHead(200, { "content-type": "text/event-stream" });
	response.write(chunk({ delta: { role: "assistant", ...delta }, finish_reason: null }));
	response.write(
		chunk(
			{ delta: {}, finish_reason: "content" in delta ? "stop" : "tool_calls" },
			{ usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
		),
	);
	response.end("data: [DONE]\n\n");
}
