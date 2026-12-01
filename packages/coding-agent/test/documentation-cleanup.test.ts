import { describe, expect, it, vi } from "vitest";
import { VERSION } from "../src/config.ts";
import { InMemorySettingsStorage, SettingsManager } from "../src/core/settings-manager.ts";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { buildSystemPrompt } from "../src/core/system-prompt.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type VersionContext = {
	session: { state: { messages: unknown[] } };
	settingsManager: SettingsManager;
};

const prototype = InteractiveMode.prototype as unknown as {
	recordInstalledVersion(this: VersionContext): void;
};

describe("documentation cleanup", () => {
	it("omits /changelog from built-in commands", () => {
		expect(BUILTIN_SLASH_COMMANDS.some((command) => command.name === "changelog")).toBe(false);
		expect("handleChangelogCommand" in InteractiveMode.prototype).toBe(false);
	});

	it("keeps dedicated docs and examples without referring to the deleted README", () => {
		const prompt = buildSystemPrompt({ cwd: "/tmp/project" });
		expect(prompt).toContain("Additional docs:");
		expect(prompt).toContain("Examples:");
		expect(prompt).not.toContain("README.md");
	});

	it("persists the installed version once without changelog files", async () => {
		const storage = new InMemorySettingsStorage();
		const settingsManager = SettingsManager.fromStorage(storage);
		const setVersion = vi.spyOn(settingsManager, "setLastChangelogVersion");
		const context: VersionContext = { session: { state: { messages: [] } }, settingsManager };
		prototype.recordInstalledVersion.call(context);
		await settingsManager.flush();
		expect(SettingsManager.fromStorage(storage).getLastChangelogVersion()).toBe(VERSION);

		prototype.recordInstalledVersion.call(context);
		expect(setVersion).toHaveBeenCalledTimes(1);
	});

	it("leaves the recorded version unchanged while resuming a conversation", async () => {
		const storage = new InMemorySettingsStorage();
		const settingsManager = SettingsManager.fromStorage(storage);
		const previousVersion = "0.0.0";
		settingsManager.setLastChangelogVersion(previousVersion);
		await settingsManager.flush();
		const context: VersionContext = {
			session: { state: { messages: [{ role: "user", content: "fixture" }] } },
			settingsManager,
		};
		prototype.recordInstalledVersion.call(context);
		await settingsManager.flush();
		expect(SettingsManager.fromStorage(storage).getLastChangelogVersion()).toBe(previousVersion);
	});
});
