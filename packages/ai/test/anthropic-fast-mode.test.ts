import { describe, expect, it, vi } from "vitest";
import { getModel, stream } from "../src/compat.ts";
import type { Model } from "../src/types.ts";

const opus = getModel("anthropic", "claude-opus-5-5");
const context = { messages: [{ role: "user" as const, content: "Hi", timestamp: 1 }] };
const fastBeta = "fast-mode-2026-02-01";

function reply(model: Model<"anthropic-messages">, speed?: "fast" | "standard") {
	const events = [
		{
			type: "message_start",
			message: {
				id: "msg_test",
				model: model.id,
				usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 10, speed },
			},
		},
		{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 30 } },
		{ type: "message_stop" },
	];
	return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

async function run(
	model: Model<"anthropic-messages">,
	responses: Response[],
	options: { anthropicFastMode?: boolean; env?: Record<string, string>; apiKey?: string } = {},
) {
	const requests: { body: Record<string, unknown>; beta: string | null }[] = [];
	const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
		const request = new Request(input, init);
		requests.push({ body: await request.json(), beta: request.headers.get("anthropic-beta") });
		const response = responses.shift();
		if (!response) throw new Error("unexpected request");
		return response;
	});
	const result = await stream(model, context, { apiKey: "sk-ant-test", fetch, ...options }).result();
	return { requests, result };
}

function reject(status: number, message: string, type = "invalid_request_error") {
	return Response.json({ type: "error", error: { type, message } }, { status });
}

describe("Anthropic fast mode", () => {
	it("uses the public speed field and doubles prices only on confirmed fast replies", async () => {
		const fast = await run(opus, [reply(opus, "fast")], { env: { PI_ANTHROPIC_FAST_MODE: "1" } });
		const slow = await run(opus, [reply(opus, "standard")], { anthropicFastMode: true });
		const unreported = await run(opus, [reply(opus)], { anthropicFastMode: true });
		expect(fast.requests[0].body.speed).toBe("fast");
		expect(fast.requests[0].beta?.includes(fastBeta) ?? false).toBe(false);
		expect(fast.result.usage.anthropicSpeed).toBe("fast");
		expect(slow.result.usage.anthropicSpeed).toBe("standard");
		expect(unreported.result.usage.anthropicSpeed).toBeUndefined();
		for (const part of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) {
			expect(fast.result.usage.cost[part]).toBeCloseTo(slow.result.usage.cost[part] * 2, 10);
			expect(unreported.result.usage.cost[part]).toBeCloseTo(slow.result.usage.cost[part], 10);
		}
	});

	it.each([429, 529, 403])("falls back once before streaming on a fast rejection (%d)", async (status) => {
		const preview = getModel("anthropic", "claude-opus-5");
		const { requests, result } = await run(
			preview,
			[reject(status, "fast mode unavailable"), reply(preview, "standard")],
			{
				anthropicFastMode: true,
			},
		);
		expect(requests).toHaveLength(2);
		expect(requests[0].body.speed).toBe("fast");
		expect(requests[0].beta).toContain(fastBeta);
		expect(requests[1].body).not.toHaveProperty("speed");
		expect(requests[1].beta?.includes(fastBeta) ?? false).toBe(false);
		expect(result).toMatchObject({ stopReason: "stop", usage: { anthropicSpeed: "standard" } });
	});

	it("does not retry unrelated request errors at standard speed", async () => {
		const { requests, result } = await run(opus, [reject(400, "messages are required")], { anthropicFastMode: true });
		expect(requests).toHaveLength(1);
		expect(result.stopReason).toBe("error");
	});

	it("does not send speed to proxies, subscription auth, or unsupported models", async () => {
		const proxy = { ...opus, baseUrl: "https://proxy.example.net" };
		const unsupported = getModel("anthropic", "claude-opus-4-8");
		const cases = [
			await run(proxy, [reply(proxy)], { anthropicFastMode: true }),
			await run(opus, [reply(opus)], { anthropicFastMode: true, apiKey: "sk-ant-oat01-test" }),
			await run(unsupported, [reply(unsupported)], { anthropicFastMode: true }),
			await run(opus, [reply(opus)], { anthropicFastMode: false, env: { PI_ANTHROPIC_FAST_MODE: "1" } }),
		];
		for (const { requests } of cases) expect(requests[0].body).not.toHaveProperty("speed");
	});
});
