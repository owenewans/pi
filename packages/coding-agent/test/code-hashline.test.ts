// checks hash-anchored UTF-8 edits without touching real user files.
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editHashlines, readHashlines } from "../src/extensions/code/hashline.ts";

let directory: string;
let path: string;
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "pi-hashline-"));
	path = join(directory, "fixture.txt");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));
const anchor = (line: string) => line.slice(0, line.indexOf("|"));

describe("hashline edits", () => {
	it("reads bounded line numbers and hashes with a full-file version", async () => {
		const text = "alpha\r\nbeta\r\ngamma\r\n";
		writeFileSync(path, text);
		const result = await readHashlines(path, directory, 2, 1);
		expect(result.content).toMatch(/^2:[a-f0-9]{8}\|beta$/);
		expect(result.version).toBe(createHash("sha256").update(text).digest("hex"));
		expect(result.totalLines).toBe(3);
		expect(result.nextLine).toBe(3);
	});
	it("replaces and inserts nonoverlapping lines while preserving CRLF", async () => {
		writeFileSync(path, "alpha\r\nbeta\r\ngamma\r\n");
		const { content, version } = await readHashlines(path, directory);
		const lines = content.split("\n");
		await editHashlines(
			path,
			version,
			[
				{ op: "replace", start: anchor(lines[0]), lines: ["first", "second"] },
				{ op: "insert_after", anchor: anchor(lines[1]), lines: ["inserted"] },
			],
			directory,
		);
		expect(readFileSync(path, "utf8")).toBe("first\r\nsecond\r\nbeta\r\ninserted\r\ngamma\r\n");
	});
	it.skipIf(process.platform === "win32")("preserves file mode under a restrictive umask", async () => {
		writeFileSync(path, "old\n");
		chmodSync(path, 0o754);
		const { version } = await readHashlines(path, directory);
		const previous = process.umask(0o077);
		try {
			await editHashlines(path, version, [{ op: "append", lines: ["new"] }], directory);
		} finally {
			process.umask(previous);
		}
		expect(readFileSync(path, "utf8")).toBe("old\nnew\n");
		expect(statSync(path).mode & 0o777).toBe(0o754);
	});
	it("rejects a stale range even when both endpoint anchors still match", async () => {
		writeFileSync(path, "first\nold\nlast\n");
		const { content, version } = await readHashlines(path, directory);
		const lines = content.split("\n");
		writeFileSync(path, "first\nnew\nlast\n");
		await expect(
			editHashlines(
				path,
				version,
				[{ op: "replace", start: anchor(lines[0]), end: anchor(lines[2]), lines: ["replacement"] }],
				directory,
			),
		).rejects.toThrow("Stale hashline version");
		expect(readFileSync(path, "utf8")).toBe("first\nnew\nlast\n");
	});
	it("rejects append with a stale version from a partial read", async () => {
		writeFileSync(path, "first\nold\n");
		const { version } = await readHashlines(path, directory, 1, 1);
		writeFileSync(path, "first\nnew\n");
		await expect(editHashlines(path, version, [{ op: "append", lines: ["appended"] }], directory)).rejects.toThrow(
			"Stale hashline version",
		);
		expect(readFileSync(path, "utf8")).toBe("first\nnew\n");
	});
	it("rejects stale anchors even with the current version", async () => {
		writeFileSync(path, "old\n");
		const { content } = await readHashlines(path, directory);
		writeFileSync(path, "new\n");
		const { version } = await readHashlines(path, directory);
		await expect(
			editHashlines(path, version, [{ op: "replace", start: anchor(content), lines: ["replacement"] }], directory),
		).rejects.toThrow("Stale hashline anchor");
		expect(readFileSync(path, "utf8")).toBe("new\n");
	});
	it("rejects overlapping edits and multiline array entries", async () => {
		writeFileSync(path, "a\nb\n");
		const { content, version } = await readHashlines(path, directory);
		const lines = content.split("\n");
		await expect(
			editHashlines(
				path,
				version,
				[
					{ op: "replace", start: anchor(lines[0]), end: anchor(lines[1]), lines: [] },
					{ op: "insert_before", anchor: anchor(lines[1]), lines: ["x"] },
				],
				directory,
			),
		).rejects.toThrow("overlap");
		await expect(editHashlines(path, version, [{ op: "append", lines: ["bad\nline"] }], directory)).rejects.toThrow(
			"one line",
		);
	});
	it("preserves an unterminated final line", async () => {
		writeFileSync(path, "first\nlast");
		const { content, version } = await readHashlines(path, directory);
		const lines = content.split("\n");
		await editHashlines(path, version, [{ op: "replace", start: anchor(lines[1]), lines: ["changed"] }], directory);
		expect(readFileSync(path, "utf8")).toBe("first\nchanged");
	});
	it("handles empty files and rejects binary or mixed line endings", async () => {
		writeFileSync(path, "");
		const { version } = await readHashlines(path, directory);
		await editHashlines(path, version, [{ op: "append", lines: ["new"] }], directory);
		expect(readFileSync(path, "utf8")).toBe("new");
		writeFileSync(path, Buffer.from([0xff, 0]));
		await expect(readHashlines(path, directory)).rejects.toThrow("UTF-8");
		writeFileSync(path, "a\r\nb\n");
		await expect(readHashlines(path, directory)).rejects.toThrow("Mixed line endings");
	});
});
