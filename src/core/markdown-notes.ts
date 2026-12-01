/**
 * Markdown notes, read the way they are meant (music-study fork,
 * 2026-12-01). PURE, browser-safe.
 *
 * Notes written in Obsidian, Typora, Notion or by a chatbot carry syntax
 * that is not the text itself: YAML properties at the top, [[wiki links]],
 * pictures pasted in as megabytes of base64, comments. normalizeMarkdown()
 * turns those into what a reader would see, so the graph extractor, a
 * lesson's material and the flashcard writer get the notes, not the markup.
 *
 * chunkMarkdown() cuts a long text for the extractor at its headings — never
 * inside a section when the section fits, never inside a code block or a
 * table — and tells each part which section it continues.
 */

/** File names that hold Markdown. */
export const MARKDOWN_FILE = /\.(?:md|markdown|mdx|mdown|mkd|mkdn|mdwn)$/i;

/** The Markdown extensions, without the dot. */
export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdx", "mdown", "mkd", "mkdn", "mdwn"] as const;

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|avif|heic)$/i;
/** Property keys that are bookkeeping, not content. */
const NOISE_KEYS = new Set([
	"created", "updated", "modified", "date", "date created", "date modified", "cssclass", "cssclasses", "id", "uid", "publish",
	"permalink", "draft", "layout", "weight", "slug", "lastmod", "banner", "cover", "image", "icon", "status",
]);

const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2").trim();

function listValue(value: string): string[] {
	const v = value.trim();
	if (v.startsWith("[") && v.endsWith("]")) return v.slice(1, -1).split(",").map(unquote).filter(Boolean);
	return v ? [unquote(v)] : [];
}

/** YAML properties at the very top (--- … --- or …), read as simple key: value pairs and lists. */
function splitFrontmatter(text: string): { props: Array<[string, string[]]>; body: string } | null {
	const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
	if (!m) return null;
	const yaml = m[1]!;
	// Only key: value lines, "- item" lists, indented continuations and comments: a rule (---)
	// followed by ordinary prose is not front matter.
	const lines = yaml.split(/\r?\n/);
	if (!lines.some((line) => /^[^\s:#][^:]*:/.test(line))) return null;
	if (!lines.every((line) => /^\s*$|^\s*#|^[^\s:#][^:]*:|^\s+\S|^-\s/.test(line))) return null;
	const props: Array<[string, string[]]> = [];
	let current: [string, string[]] | null = null;
	for (const line of lines) {
		const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line);
		if (item && current) { const v = unquote(item[1]!); if (v) current[1].push(v); continue; }
		const kv = /^([^\s:#][^:]*):\s*(.*)$/.exec(line);
		if (kv) {
			current = [kv[1]!.trim(), listValue(kv[2]!)];
			props.push(current);
		}
	}
	return { props, body: text.slice(m[0].length) };
}

/** The properties a reader would want: the title as a heading, aliases, tags and other short text. */
function propertiesBlock(props: Array<[string, string[]]>, body: string): string {
	const lines: string[] = [];
	const get = (key: string) => props.find(([k]) => k.toLowerCase() === key)?.[1] ?? [];
	const title = get("title")[0];
	if (title && !/^#\s/m.test(body)) lines.push(`# ${title}`);
	const aliases = [...get("aliases"), ...get("alias")];
	if (aliases.length) lines.push(`Also called: ${aliases.join(", ")}`);
	const tags = [...get("tags"), ...get("tag")].map((t) => t.replace(/^#/, ""));
	if (tags.length) lines.push(`Tags: ${tags.join(", ")}`);
	for (const [key, values] of props) {
		const k = key.toLowerCase();
		if (["title", "aliases", "alias", "tags", "tag"].includes(k) || NOISE_KEYS.has(k)) continue;
		const value = values.join(", ");
		if (value && value.length <= 300 && !/^[\d\-:T. +Z]+$/.test(value)) lines.push(`${key}: ${value}`);
	}
	return lines.join("\n");
}

/** Pictures pasted in as data: URLs (they can be megabytes) become placeholders. Keeps lines. */
export function stripInlineImages(text: string): string {
	return text
		.replace(/!\[([^\]\n]*)\]\(\s*<?data:[^)\s]*>?(?:\s+"[^"]*")?\s*\)/g, (_, alt: string) => (alt.trim() ? `[figure: ${alt.trim()}]` : "[figure]"))
		.replace(/<img\b[^>]*\bsrc\s*=\s*["']data:[^"']*["'][^>]*>/gi, (tag: string) => {
			const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]?.trim();
			return alt ? `[figure: ${alt}]` : "[figure]";
		})
		// A reference-style definition holding a data: URL ("[img1]: data:image/png;base64,…").
		.replace(/^(\s*\[[^\]\n]+\]:\s*)data:\S+/gm, "$1[figure]");
}

/** [[Page]], [[Page|shown text]], [[Page#Heading]], ![[picture.png]] and ![[Note]] as a reader sees them. */
function wikiLinks(text: string): string {
	return text.replace(/(!?)\[\[([^\]\n|]+?)(?:\|([^\]\n]*))?\]\]/g, (_, embed: string, target: string, shown?: string) => {
		const [page = "", ...anchor] = target.split("#");
		const name = page.trim();
		const heading = anchor.join(" › ").replace(/^\^.*/, "").trim();
		if (embed) {
			if (IMAGE_EXT.test(name)) return shown?.trim() && !/^\d+(?:x\d+)?$/.test(shown.trim()) ? `[figure: ${shown.trim()}]` : `[figure: ${name}]`;
			return `[embedded note: ${[name, heading].filter(Boolean).join(" › ")}]`;
		}
		if (shown?.trim()) return shown.trim();
		return [name, heading].filter(Boolean).join(" › ") || target;
	});
}

/** Apply a rewrite outside fenced code blocks only (code stays as written). */
function outsideCode(text: string, rewrite: (prose: string) => string): string {
	const parts = text.split(/(^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)[ \t]*$)/m);
	return parts.map((part, i) => (i % 2 === 1 ? part : rewrite(part))).join("");
}

/**
 * Markdown notes as a reader sees them: properties as a short header,
 * wiki links as their text, pasted pictures as placeholders, comments and
 * block ids gone, callouts labelled. Plain text passes through unchanged.
 */
export function normalizeMarkdown(text: string): string {
	let body = text.replace(/\r\n?/g, "\n");
	let header = "";
	const front = splitFrontmatter(body);
	if (front) {
		body = front.body;
		header = propertiesBlock(front.props, body);
	}
	body = stripInlineImages(body);
	body = outsideCode(body, (prose) => wikiLinks(prose)
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/%%[\s\S]*?%%/g, "")
		// Obsidian block ids at the end of a line ("… ^a1b2c3").
		.replace(/[ \t]+\^[A-Za-z0-9-]+[ \t]*$/gm, "")
		// Callouts: "> [!note]- Title" → "> Note: Title".
		.replace(/^(\s*>+\s*)\[!(\w+)\][+-]?[ \t]*(.*)$/gm, (_, quote: string, kind: string, title: string) =>
			`${quote}${kind[0]!.toUpperCase()}${kind.slice(1).toLowerCase()}${title.trim() ? `: ${title.trim()}` : ":"}`));
	if (!front && body === text.replace(/\r\n?/g, "\n")) return text; // nothing to change: byte for byte as written
	return header ? `${header}\n\n${body.replace(/^\n+/, "")}` : body;
}

// ─── chunking ────────────────────────────────────────────────────────────

const tokens = (text: string) => Math.ceil(text.length / 4);
const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;

interface Unit { text: string }
interface Section { path: string[]; level: number; units: Unit[] }

/** The text as sections (split at headings), each a list of units that are never cut: a line, a code block, a table. */
function sections(text: string): Section[] {
	const lines = text.split("\n");
	const out: Section[] = [{ path: [], level: 0, units: [] }];
	const stack: Array<{ level: number; title: string }> = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const fence = /^\s{0,3}(```+|~~~+)/.exec(line);
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence[1]![0] === "`" ? "`" : "~"}{${fence[1]!.length},}\\s*$`);
			let j = i + 1;
			while (j < lines.length && !close.test(lines[j]!)) j++;
			out.at(-1)!.units.push({ text: lines.slice(i, Math.min(j, lines.length - 1) + 1).join("\n") });
			i = j;
			continue;
		}
		if (/^\s*\|.*\|\s*$/.test(line)) {
			let j = i;
			while (j + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[j + 1]!)) j++;
			out.at(-1)!.units.push({ text: lines.slice(i, j + 1).join("\n") });
			i = j;
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading) {
			const level = heading[1]!.length;
			while (stack.length && stack.at(-1)!.level >= level) stack.pop();
			stack.push({ level, title: heading[2]!.replace(/[*_`]/g, "").trim() });
			out.push({ path: stack.map((s) => s.title), level, units: [{ text: line }] });
			continue;
		}
		out.at(-1)!.units.push({ text: line });
	}
	return out.filter((s) => s.units.length > 0);
}

/** The note that opens a part which does not start at the top of its section path. */
function contextLine(path: readonly string[], continued: boolean): string {
	if (path.length === 0) return "";
	return continued ? `(continued: ${path.join(" › ")})` : `(in: ${path.join(" › ")})`;
}

/**
 * Cut a text into parts of at most `budget` tokens (chars/4, as everywhere
 * in the app), at headings where it can: whole sections stay together when
 * they fit, a section that does not fit is cut between lines (a code block
 * or a table stays whole), and a part that starts inside a section, or
 * below a parent heading, opens with a line naming where it is. A unit
 * bigger than the budget rides alone. Text without headings is cut by line,
 * as before. Pure.
 */
export function chunkMarkdown(text: string, budget: number): string[] {
	if (text.trim().length === 0) return [];
	const out: string[] = [];
	let current = "";
	const push = () => { if (current.trim().length > 0) out.push(current); current = ""; };
	const append = (piece: string) => { current = current.length === 0 ? piece : `${current}\n${piece}`; };
	for (const section of sections(text)) {
		const whole = section.units.map((u) => u.text).join("\n");
		const parents = section.path.slice(0, -1);
		const opener = (continued: boolean) => contextLine(continued ? section.path : parents, continued);
		if (current.length > 0 && tokens(`${current}\n${whole}`) <= budget) { append(whole); continue; }
		const fresh = [opener(false), whole].filter(Boolean).join("\n");
		if (tokens(fresh) <= budget || (section.level === 0 && tokens(whole) <= budget)) {
			push();
			current = section.level === 0 ? whole : fresh;
			continue;
		}
		// The section does not fit in one part: cut it between units. A part
		// never ends right after its context line or its heading.
		push();
		const head = opener(false);
		current = head && section.level > 0 ? head : "";
		let body = false;
		section.units.forEach((unit, k) => {
			const isHeading = k === 0 && section.level > 0;
			const candidate = current.length === 0 ? unit.text : `${current}\n${unit.text}`;
			if (body && tokens(candidate) > budget) {
				push();
				const more = opener(true);
				current = more && section.level > 0 ? `${more}\n${unit.text}` : unit.text;
			} else {
				current = candidate;
			}
			if (!isHeading) body = true;
		});
	}
	push();
	return out;
}
