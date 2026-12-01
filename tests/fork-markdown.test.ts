/**
 * Music-study fork: Markdown notes read as a reader sees them (properties,
 * [[wiki links]], pasted pictures, comments) and cut at their headings for
 * the graph extractor.
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { chunkMarkdown, MARKDOWN_FILE, normalizeMarkdown, stripInlineImages } from "../src/core/markdown-notes.ts";
import { materialKindFor, MATERIAL_ACCEPT } from "../src/core/materials.ts";
import { IMPORT_ACCEPT, IMPORT_EXTENSIONS } from "../lib/notes-import-limits.ts";
import { createPluginDocumentConverter } from "../src/server/plugin-documents.ts";
import { createReadTool } from "../src/agent/tools/read.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-markdown-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("Markdown as a reader sees it", () => {
	it("turns properties into a short header: the title as a heading, aliases, tags and other text", () => {
		const note = "---\ntitle: Период\naliases: [Periode, \"Period\"]\ntags:\n  - formenlehre\n  - \"#satzlehre\"\ncreated: 2026-11-20\ncssclasses: wide\nТема: Классическая форма\n---\nПериод состоит из двух предложений.\n";
		assert.equal(normalizeMarkdown(note), "# Период\nAlso called: Periode, Period\nTags: formenlehre, satzlehre\nТема: Классическая форма\n\nПериод состоит из двух предложений.\n");
		assert.equal(normalizeMarkdown("---\ntitle: Kadenz\n---\n# Die Kadenz\nT S D T\n"), "# Die Kadenz\nT S D T\n", "a note with its own heading keeps it");
	});

	it("does not mistake a horizontal rule and prose for properties", () => {
		const text = "---\nDer Satz: eine Einführung in die Formenlehre.\nZweite Zeile ohne Doppelpunkt.\n---\nText.";
		assert.equal(normalizeMarkdown(text), text);
	});

	it("shows wiki links as their text, embeds as placeholders, and leaves code alone", () => {
		const note = "См. [[Vordersatz|предложение]], [[Nachsatz]], [[Satz#Präsentation]] и [[#Kadenz]], [[Note#^a1b2]].\n![[beispiel.png|400]] ![[beispiel 2.jpg|Takt 1-8]] ![[Periode]]\n```\n[[stays]] %%stays%% <!-- stays -->\n```";
		assert.equal(normalizeMarkdown(note), "См. предложение, Nachsatz, Satz › Präsentation и Kadenz, Note.\n[figure: beispiel.png] [figure: Takt 1-8] [embedded note: Periode]\n```\n[[stays]] %%stays%% <!-- stays -->\n```");
	});

	it("replaces pasted base64 pictures, drops comments and block ids, and labels callouts", () => {
		const note = `Notenbeispiel: ![Beethoven op. 2](${PNG}) und ![](${PNG})\n<img alt="Takt 1" src="${PNG}">\n[pic]: ${PNG}\n<!-- черновик -->Text %%versteckt%% bleibt. ^abc123\n> [!tip]- Merke\n> Halbschluss in Takt 4.\n> [!NOTE]\n> Plain.`;
		assert.equal(normalizeMarkdown(note), "Notenbeispiel: [figure: Beethoven op. 2] und [figure]\n[figure: Takt 1]\n[pic]: [figure]\nText  bleibt.\n> Tip: Merke\n> Halbschluss in Takt 4.\n> Note:\n> Plain.");
	});

	it("leaves plain text and ordinary Markdown unchanged", () => {
		for (const text of ["Just a line.", "# Heading\n\n- item\n- item\n\n| a | b |\n|---|---|\n| 1 | 2 |\n", "Link: [Caplin](https://example.org) and ![alt](bild.png)"]) {
			assert.equal(normalizeMarkdown(text), text);
		}
	});

	it("the read tool's version keeps every line where it was", () => {
		const text = `a\n![x](${PNG})\nb`;
		assert.equal(stripInlineImages(text), "a\n[figure: x]\nb");
	});
});

/** The cut before the fork's change: greedy by line. */
function byLine(text: string, budget: number): string[] {
	const out: string[] = [];
	let current = "";
	for (const line of text.split("\n")) {
		const candidate = current.length === 0 ? line : `${current}\n${line}`;
		if (current.length > 0 && Math.ceil(candidate.length / 4) > budget) { out.push(current); current = line; } else current = candidate;
	}
	if (current.trim()) out.push(current);
	return out;
}

describe("long notes cut at their headings", () => {
	it("text without headings is cut by line, exactly as before", () => {
		const text = Array.from({ length: 40 }, (_, i) => `note line ${i}: ${"x".repeat(i % 7 * 9)}`).join("\n");
		for (const budget of [10, 20, 64, 4096]) assert.deepEqual(chunkMarkdown(text, budget), byLine(text, budget), `budget ${budget}`);
		assert.deepEqual(chunkMarkdown("  \n ", 10), []);
	});

	it("keeps sections whole when they fit and names where each part sits", () => {
		const doc = ["# Formenlehre", "Intro.", "## Satz", "Satz text.", "### Präsentation", "Short.", "## Periode", "x".repeat(100)].join("\n");
		assert.deepEqual(chunkMarkdown(doc, 8), [
			"# Formenlehre\nIntro.",
			"(in: Formenlehre)\n## Satz\nSatz text.",
			"(in: Formenlehre › Satz)\n### Präsentation\nShort.",
			`(in: Formenlehre)\n## Periode\n${"x".repeat(100)}`,
		]);
		assert.deepEqual(chunkMarkdown(doc, 4096), [doc], "everything fits: one part");
	});

	it("cuts a long section between lines, never inside a table or a code block, and says which section continues", () => {
		const table = "| Funktion | Symbol |\n|---|---|\n| Tonika | T |\n| Dominante | D |";
		const code = "```abc\nX:1\nK:C\nCDEF|GABc|\n```";
		const doc = ["## Kadenz", "Line one about cadences.", table, "Line two about cadences.", code, "Line three."].join("\n");
		const parts = chunkMarkdown(doc, 16);
		assert.ok(parts.length > 2);
		for (const part of parts) {
			if (part.includes("| Tonika")) assert.ok(part.includes(table), "the table stays whole");
			if (part.includes("X:1")) assert.ok(part.includes(code), "the code block stays whole");
		}
		assert.equal(parts[0]!.startsWith("## Kadenz"), true);
		for (const part of parts.slice(1)) assert.match(part, /^\(continued: Kadenz\)\n/);
		assert.equal(parts.map((p) => p.replace(/^\(continued: Kadenz\)\n/, "")).join("\n"), doc, "nothing lost, nothing repeated");
	});
});

describe("where the app reads Markdown", () => {
	it("takes every common Markdown extension", () => {
		for (const name of ["a.md", "b.MARKDOWN", "c.mdx", "d.mdown", "e.mkd", "f.mkdn", "g.mdwn"]) {
			assert.ok(MARKDOWN_FILE.test(name), name);
			assert.ok(IMPORT_EXTENSIONS.test(name), name);
			assert.equal(materialKindFor(name), "text", name);
		}
		assert.ok(IMPORT_ACCEPT.split(",").includes(".mdx"));
		assert.ok(MATERIAL_ACCEPT.split(",").includes(".mkd"));
	});

	it("the agent's read tool drops pasted pictures from a .md file", async () => {
		const file = path.join(tmp, "Periode.md");
		fs.writeFileSync(file, `# Periode\n![Takt 1-8](${PNG})\nText.`);
		const result = await createReadTool().execute("c1", { path: file }) as { content: { text: string }[] };
		assert.equal(result.content.map((c) => c.text).join(""), "# Periode\n[figure: Takt 1-8]\nText.");
	});

	it("the plugins' document converter reads a .md note as a reader sees it", async () => {
		const form = new FormData();
		form.append("file", new File(["---\ntags: [satz]\n---\nSiehe [[Periode|die Periode]]."], "satz.md"));
		const out = await createPluginDocumentConverter().convert(new Request("http://plugin.local/documents", { method: "POST", body: form }), new AbortController().signal);
		assert.deepEqual(out, { name: "satz.md", markdown: "Tags: satz\n\nSiehe die Periode.", notices: [] });
	});
});
