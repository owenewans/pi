import type { Api, Model } from "../types.ts";

export function isAnthropicApiUrl(url: string): boolean {
	return URL.parse(url)?.origin === "https://api.anthropic.com";
}

export function isFirstPartyAnthropicMessages(model: Model<Api>): boolean {
	return model.api === "anthropic-messages" && model.provider === "anthropic" && isAnthropicApiUrl(model.baseUrl);
}
