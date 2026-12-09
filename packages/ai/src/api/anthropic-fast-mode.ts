import Anthropic from "@anthropic-ai/sdk";
import { calculateCost } from "../models.ts";
import type { Model, Usage } from "../types.ts";
import { isFirstPartyAnthropicMessages } from "../utils/anthropic-endpoint.ts";

export const ANTHROPIC_FAST_MODE_BETA = "fast-mode-2026-02-01";

export function supportsAnthropicFastMode(model: Model<"anthropic-messages">): boolean {
	return (
		isFirstPartyAnthropicMessages(model) && /^(?:claude-(?:fable|mythos)-5-2|claude-opus-5(?:-5)?)$/.test(model.id)
	);
}

export function applyResponseSpeed(usage: Usage, speed: unknown): void {
	if (speed === "standard" || speed === "fast") usage.anthropicSpeed = speed;
}

export function calculateAnthropicCost(model: Model<"anthropic-messages">, usage: Usage): void {
	const cost = calculateCost(model, usage);
	if (usage.anthropicSpeed !== "fast" || !supportsAnthropicFastMode(model)) return;
	// Anthropic doubles standard rates, including prompt cache reads and writes.
	cost.input *= 2;
	cost.output *= 2;
	cost.cacheRead *= 2;
	cost.cacheWrite *= 2;
	cost.total *= 2;
}

export function isFastModeRejection(error: unknown): boolean {
	if (!(error instanceof Anthropic.APIError)) return false;
	if (error.status === 429 || error.status === 529) return true;
	return (error.status === 400 || error.status === 403) && /\b(speed|fast[-_ ]mode)\b/i.test(error.message);
}
