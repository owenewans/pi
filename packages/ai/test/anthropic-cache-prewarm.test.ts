import { describe, expect, it, vi } from "vitest";
import { streamSimple } from "../src/api/anthropic-messages.ts";
import { getCacheWarmingRequestOptions } from "../src/cache-warming.ts";
import { getModel, normalizeContext } from "../src/compat.ts";

const model = getModel("anthropic", "claude-opus-5");
const context = normalizeContext({
	messages: [{ role: "user", content: "Keep this prefix", timestamp: 1 }],
});

function mockPrewarm() {
	return vi.fn<typeof fetch>(async () =>
		Response.json({
			id: "msg_prewarm",
			content: [],
			stop_reason: "max_tokens",
			usage: {
				input_tokens: 3,
				output_tokens: 0,
				cache_read_input_tokens: 90_000,
				cache_creation_input_tokens: 200,
				cache_creation: { ephemeral_1h_input_tokens: 200 },
			},
		}),
	);
}

describe("Anthropic prompt-cache prewarm", () => {
	it("reads the cache without streaming, generating output, or continuing a thread", async () => {
		const fetch = mockPrewarm();
		const onPayload = vi.fn();
		const onResponse = vi.fn();
		const options = getCacheWarmingRequestOptions(
			{
				apiKey: "sk-ant-test",
				fetch,
				onPayload,
				onResponse,
				sessionId: "prewarm-test",
				maxTokens: 4096,
			},
			new AbortController().signal,
			model,
		);
		const stream = streamSimple(model, context, options);
		const events: string[] = [];
		for await (const event of stream) events.push(event.type);
		expect(events).toEqual(["start", "done"]);
		expect(fetch).toHaveBeenCalledOnce();
		expect(onPayload).toHaveBeenCalledOnce();
		const [input, init] = fetch.mock.calls[0];
		const sent = await new Request(input, init).json();
		const { betas, ...hooked } = onPayload.mock.calls[0][0];
		expect(betas).toBeDefined();
		expect(hooked.max_tokens).toBe(4096);
		expect(sent).toEqual({ ...hooked, max_tokens: 0, stream: false });
		expect(sent).not.toHaveProperty("thread");
		expect(onResponse).toHaveBeenCalledOnce();
		expect(await stream.result()).toMatchObject({
			responseId: "msg_prewarm",
			content: [],
			stopReason: "length",
			usage: {
				input: 3,
				output: 0,
				cacheRead: 90_000,
				cacheWrite: 200,
				cacheWrite1h: 200,
				totalTokens: 90_203,
			},
		});
	});

	it("keeps one-token replays on proxies", () => {
		const signal = new AbortController().signal;
		const proxy = {
			...model,
			baseUrl: "https://api.anthropic.com.example.org",
		};
		expect(getCacheWarmingRequestOptions({}, signal, proxy)).toMatchObject({
			maxTokens: 1,
			cachePrewarm: false,
		});
	});

	it("rejects incompatible hooked payloads before sending", async () => {
		const fetch = mockPrewarm();
		const result = await streamSimple(model, context, {
			apiKey: "sk-ant-test",
			fetch,
			cachePrewarm: true,
			onPayload: (payload) => ({
				...(payload as object),
				output_config: { format: { type: "json_schema" } },
			}),
		}).result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("structured output");
		expect(fetch).not.toHaveBeenCalled();
	});
});
