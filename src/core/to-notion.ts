// Obsidian Markdown → Notion-flavoured Markdown (block level).

import type { Block, ListBlock, QuoteBlock, TableBlock } from "./ast";
import { CALLOUT_STYLES, calloutStyle, canonicalCalloutType, nearestNotionColor, NotionColorName, toNotionLang } from "./colors";
import { fullyBold, obsidianInlineToNotion, ToNotionInlineCtx } from "./inline";
import { parseBlocks } from "./parser";
import { attrsToString, isOnlyEmoji, longestRun, parseAttrs } from "./util";

export type AssetKind = "image" | "file" | "pdf" | "video" | "audio";

export interface ToNotionCtx extends ToNotionInlineCtx {
	/**
	 * Register a local attachment. Returns a placeholder line that the engine
	 * replaces with an uploaded file block, or null if the file cannot be found.
	 */
	registerAsset(target: string, caption: string, kind: AssetKind): string | null;
}

export const RAW_MARKER = "notion-raw";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif|tiff?|ico)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|ogv|m4v|avi)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|flac|aac|opus|3gp)$/i;

export function assetKind(target: string): AssetKind | null {
	if (IMAGE_EXT.test(target)) return "image";
	if (/\.pdf$/i.test(target)) return "pdf";
	if (VIDEO_EXT.test(target)) return "video";
	if (AUDIO_EXT.test(target)) return "audio";
	if (/\.[a-z0-9]{1,6}$/i.test(target) && !/\.md$/i.test(target)) return "file";
	return null;
}

/** Split "img.png|caption|300" style embed options. */
export function parseEmbedAlias(alias: string | undefined): { caption: string; size?: string; align?: string } {
	if (!alias) return { caption: "" };
	const parts = alias.split("|");
	const caption: string[] = [];
	let size: string | undefined;
	let align: string | undefined;
	for (const p of parts) {
		const t = p.trim();
		if (/^\d+(x\d+)?$/.test(t)) size = t;
		else if (/^(left|center|right|inline)$/i.test(t)) align = t.toLowerCase();
		else if (t) caption.push(p.trim());
	}
	return { caption: caption.join(" | "), size, align };
}

interface Converted {
	/** One Notion markdown string per top-level Obsidian block ("" = dropped). */
	chunks: string[];
	/** Exact Obsidian source of each top-level block. */
	sources: string[];
}

export function obsidianToNotion(body: string, ctx: ToNotionCtx): Converted {
	const blocks = parseBlocks(body, "obsidian");
	return {
		chunks: blocks.map((b) => convertBlock(b, ctx)),
		sources: blocks.map((b) => b.raw),
	};
}

export function convertBlocksToNotion(blocks: Block[], ctx: ToNotionCtx): string {
	return blocks.map((b) => convertBlock(b, ctx)).filter((s) => s !== "").join("\n\n");
}

function inline(text: string, ctx: ToNotionCtx): string {
	return obsidianInlineToNotion(text, { ...ctx, mode: "block" });
}

function colorFromSpanWrap(text: string): { color: string; inner: string } | null {
	const m = /^<span\s+style="([^"]*)">([\s\S]*)<\/span>$/.exec(text.trim());
	if (!m || /<span/i.test(m[2])) return null;
	const fg = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(m[1]);
	const bg = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(m[1]);
	if (bg && !fg) {
		const c = nearestNotionColor(bg[1], "bg");
		return c ? { color: `${c}_bg`, inner: m[2] } : null;
	}
	if (fg && !bg) {
		const c = nearestNotionColor(fg[1], "text");
		return c ? { color: c, inner: m[2] } : null;
	}
	return null;
}

function convertBlock(b: Block, ctx: ToNotionCtx): string {
	switch (b.type) {
		case "heading": {
			const level = Math.min(Math.max(b.level, 1), 4);
			const text = b.text.replace(/[ \t]+\^[A-Za-z0-9-]+$/, "");
			const wrap = colorFromSpanWrap(text);
			if (wrap) return `<h${level} color="${wrap.color}">\n${inline(wrap.inner, ctx)}\n</h${level}>`;
			return `${"#".repeat(level)} ${inline(text, ctx)}`;
		}
		case "paragraph":
			return convertParagraph(b.text, ctx);
		case "hr":
			return "---";
		case "code": {
			const lang = toNotionLang(b.info);
			const fence = "`".repeat(Math.max(3, longestRun(b.body, "`") + 1));
			return `${fence}${lang === "plain text" ? "" : lang}\n${b.body}\n${fence}`;
		}
		case "math":
			return `$$\n${b.body}\n$$`;
		case "table":
			return convertTable(b, ctx);
		case "quote":
			return convertQuote(b, ctx);
		case "list":
			return convertList(b, ctx);
		case "comment": {
			const body = b.raw.trim().replace(/^%%/, "").replace(/%%$/, "");
			const m = new RegExp(`^\\s*${RAW_MARKER}\\s*\\n?`).exec(body);
			if (m) return body.slice(m[0].length).replace(/\n$/, "").trim();
			return "";
		}
		case "columns": {
			const cols = b.columns.filter((c) => c.children.length > 0);
			if (cols.length === 0) return "";
			if (cols.length === 1) return convertBlocksToNotion(cols[0].children, ctx);
			const total = cols.reduce((s, c) => s + (c.ratio ?? 0), 0);
			const parts = cols.map((c) => {
				const ratio = c.ratio && total > 0 ? Math.round((c.ratio / total) * 100) : undefined;
				const inner = convertBlocksToNotion(c.children, ctx) || "<p />";
				return `<column${ratio ? ` ratio="${ratio}"` : ""}>\n${inner}\n</column>`;
			});
			return `<columns>\n${parts.join("\n")}\n</columns>`;
		}
		case "footdef":
			return `<p color="gray">\n\\[${b.id}\\] ${inline(b.text, ctx)}\n</p>`;
		case "html":
			return convertHtmlBlock(b.raw, ctx);
		case "tag":
			return b.raw;
	}
	return "";
}

function convertParagraph(text: string, ctx: ToNotionCtx): string {
	const lines = text.split("\n");
	// A paragraph made only of embeds/images becomes media blocks.
	const media = lines.map((l) => mediaLine(l.trim(), ctx));
	if (media.every((m) => m !== null)) return (media).join("\n\n");
	const wrap = colorFromSpanWrap(text);
	if (wrap) return `<p color="${wrap.color}">\n${inline(wrap.inner, ctx)}\n</p>`;
	return inline(text, ctx);
}

/** Convert a line that is a single embed or image into a Notion media block, else null. */
function mediaLine(line: string, ctx: ToNotionCtx): string | null {
	let m = /^!\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(line);
	if (m) {
		const target = m[1].trim();
		const kind = assetKind(target);
		const { caption } = parseEmbedAlias(m[3]);
		if (!kind) {
			// Note transclusion → mention of that note.
			const r = ctx.resolveWikilink(target, undefined, m[2]?.slice(1));
			return r.url ? `<mention url="${r.url}">${r.label}</mention>` : `${r.label}`;
		}
		const ph = ctx.registerAsset(target, caption, kind);
		if (ph) return ph;
		return caption ? `${caption} (${target})` : target;
	}
	m = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"([^"]*)")?\)$/.exec(line);
	if (m) {
		const url = m[2];
		const { caption } = parseEmbedAlias(m[1]);
		if (/^https?:\/\//i.test(url)) {
			let kind: AssetKind | "embed" = assetKind(url.split("?")[0]) ?? "image";
			if (/(?:youtube\.com|youtu\.be|vimeo\.com|loom\.com)\//i.test(url)) kind = "video";
			else if (/(?:twitter\.com|x\.com|figma\.com|codepen\.io|gist\.github\.com)\//i.test(url)) kind = "embed";
			if (kind === "file") kind = "embed";
			if (kind === "image") return `![${escapeCaption(caption)}](${url})`;
			return `<${kind} source="${url}">${escapeCaption(caption)}</${kind}>`;
		}
		let decoded = url;
		try {
			decoded = decodeURIComponent(url);
		} catch {
			/* keep */
		}
		const kind = assetKind(decoded) ?? "image";
		const ph = ctx.registerAsset(decoded, caption, kind);
		return ph ?? caption;
	}
	return null;
}

function escapeCaption(s: string): string {
	return s.replace(/[[\]]/g, (c) => `\\${c}`);
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

interface CellInfo {
	text: string;
	bg: NotionColorName | null;
	fg: NotionColorName | null;
	width?: number;
}

/** Strip Power Tables wrapper spans and pick up their colours / widths. */
function readCell(raw: string): CellInfo {
	let text = raw;
	let bg: NotionColorName | null = null;
	let fg: NotionColorName | null = null;
	let width: number | undefined;
	const m = /^<span\s+class="ptb"([^>]*)>([\s\S]*)<\/span>$/.exec(text.trim());
	if (m) {
		const a = parseAttrs(m[1]);
		text = m[2];
		if (a["data-w"]) width = parseInt(a["data-w"], 10);
		if (a.style) {
			const b = /background(?:-color)?\s*:\s*([^;]+)/i.exec(a.style);
			const f = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(a.style);
			if (b) bg = nearestNotionColor(b[1], "bg");
			if (f) fg = nearestNotionColor(f[1], "text");
		}
	}
	return { text, bg, fg, width };
}

function convertTable(b: TableBlock, ctx: ToNotionCtx): string {
	const cells = b.rows.map((r) => r.map(readCell));
	const cols = Math.max(...b.rows.map((r) => r.length));
	const needsHtml = cells.some((r) => r.some((c) => c.bg || c.fg || c.width || /<br\s*\/?>/i.test(c.text)));
	const cellInline = (t: string) => obsidianInlineToNotion(t, { ...ctx, mode: "table" });
	if (!needsHtml) {
		const rows = b.rows.map((r) => {
			const full = [...r, ...Array.from({ length: Math.max(0, cols - r.length) }, () => "")];
			return `| ${full.map((c) => cellInline(c)).join(" | ")} |`;
		});
		const delim = `| ${Array.from({ length: cols }, (_, i) => {
			const a = b.align[i];
			return a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---";
		}).join(" | ")} |`;
		return [rows[0], delim, ...rows.slice(1)].join("\n");
	}
	const widths = cells[0].map((c) => c.width);
	const out: string[] = [`<table fit-page-width="true" header-row="true">`];
	if (widths.some((w) => w)) {
		out.push("<colgroup>");
		for (let i = 0; i < cols; i++) out.push(`<col${widths[i] ? ` width="${widths[i]}"` : ""} />`);
		out.push("</colgroup>");
	}
	cells.forEach((row, ri) => {
		out.push("<tr>");
		for (let i = 0; i < cols; i++) {
			const c = row[i] ?? { text: "", bg: null, fg: null };
			const tag = ri === 0 ? "th" : "td";
			const color = c.bg ? `${c.bg}_bg` : c.fg ? c.fg : undefined;
			out.push(`<${tag}${attrsToString({ color })}>${cellInline(c.text.replace(/\\\|/g, "|"))}</${tag}>`);
		}
		out.push("</tr>");
	});
	out.push("</table>");
	return out.join("\n");
}

// ---------------------------------------------------------------------------
// Quotes, callouts, toggles, columns callouts
// ---------------------------------------------------------------------------

interface MetaColors {
	bg: NotionColorName | null;
	fg: NotionColorName | null;
	emoji: string | null;
	plain: NotionColorName | null;
}

function parseMeta(meta: string): MetaColors {
	const res: MetaColors = { bg: null, fg: null, emoji: null, plain: null };
	let positional = 0;
	for (const token of meta.split("|").map((t) => t.trim()).filter(Boolean)) {
		const pref = /^(bg|fg)-(.+)$/i.exec(token);
		if (pref) {
			const kind = pref[1].toLowerCase() as "bg" | "fg";
			const c = nearestNotionColor(pref[2], kind === "bg" ? "bg" : "text");
			if (c) res[kind] = c;
			continue;
		}
		if (token.startsWith("#")) {
			const c = nearestNotionColor(token, positional === 0 ? "bg" : "text");
			if (c) res[positional === 0 ? "bg" : "fg"] = c;
			positional++;
			continue;
		}
		const words = token.split(/\s+/);
		const color = words.find((w) => nearestNotionColor(w.toLowerCase(), "text") && /^[a-z]+$/i.test(w));
		if (color && words.length <= 2) {
			const c = nearestNotionColor(color.toLowerCase(), "text");
			if (words.some((w) => w.toLowerCase() === "bg")) res.bg = c;
			else res.plain = c;
			continue;
		}
		const cm = /^color:\s*(.+)$/i.exec(token);
		if (cm) {
			res.plain = nearestNotionColor(cm[1], "text");
			continue;
		}
		if (isOnlyEmoji(token)) res.emoji = token;
	}
	return res;
}

function splitTitle(title: string): { emoji: string | null; text: string } {
	const t = title.trim();
	if (!t) return { emoji: null, text: "" };
	if (isOnlyEmoji(t)) return { emoji: t, text: "" };
	const m = /^((?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:\u200d|\ufe0f|\u20e3|\p{Emoji_Modifier}|\p{Extended_Pictographic})*)\s+(.+)$/u.exec(t);
	if (m) return { emoji: m[1], text: m[2] };
	return { emoji: null, text: t };
}

const ALIGN_TYPES = new Set(["center", "justify", "left", "right"]);

function convertQuote(b: QuoteBlock, ctx: ToNotionCtx): string {
	const c = b.callout;
	if (!c) {
		// Plain block quote.
		if (b.children.length === 1 && b.children[0].type === "paragraph") {
			return inline(b.children[0].text, ctx)
				.split("\n")
				.map((l) => `> ${l}`)
				.join("\n");
		}
		return containerWithTitle("quote", {}, b.children, ctx);
	}
	const type = canonicalCalloutType(c.type);
	const meta = parseMeta(c.meta);

	if (ALIGN_TYPES.has(type)) return convertBlocksToNotion(b.children, ctx);

	if (type === "cols") return convertColsCallout(b, ctx);

	if (type === "quote") {
		const color = meta.bg ? `${meta.bg}_bg` : meta.fg ? meta.fg : meta.plain ? meta.plain : undefined;
		const children = [...b.children];
		if (c.title) children.unshift({ type: "paragraph", text: c.title, raw: c.title });
		return containerWithTitle("quote", { color }, children, ctx);
	}

	const style = calloutStyle(type);
	const colorName = meta.bg ?? meta.plain ?? meta.fg ?? style?.color ?? "gray";

	if (c.fold) {
		// Foldable callout → Notion toggle (plain toggle for the default "note" type).
		const isPlain = type === "note" && !meta.bg && !meta.plain && !meta.fg;
		const title = c.title || (style ? capitalize(type) : capitalize(c.type));
		return containerWithTitle("toggle", { color: isPlain ? undefined : `${colorName}_bg` }, b.children, ctx, title);
	}

	const { emoji, text } = splitTitle(c.title);
	const icon = emoji ?? meta.emoji ?? style?.icon ?? CALLOUT_STYLES.note.icon;
	const attrs = { icon, color: `${colorName}_bg` };
	if (text) return containerWithTitle("callout", attrs, b.children, ctx, `**${text}**`);
	return containerWithTitle("callout", attrs, b.children, ctx);
}

/**
 * Emit Notion's container shape: <tag attrs>\nTitle\n\nchildren\n</tag>.
 * If no explicit title is given, the first paragraph child becomes the title.
 */
function containerWithTitle(tag: string, attrs: Record<string, string | undefined>, children: Block[], ctx: ToNotionCtx, title?: string): string {
	const kids = [...children];
	let titleText: string;
	if (title !== undefined) titleText = inline(title, ctx);
	else if (kids.length && kids[0].type === "paragraph" && !paragraphIsMedia(kids[0].text, ctx)) titleText = inline((kids.shift() as { text: string }).text, ctx);
	else titleText = "<p />";
	const body = convertBlocksToNotion(kids, ctx);
	return `<${tag}${attrsToString(attrs)}>\n${titleText || "<p />"}${body ? `\n\n${body}` : ""}\n</${tag}>`;
}

function paragraphIsMedia(text: string, ctx: ToNotionCtx): boolean {
	return text.split("\n").every((l) => /^!\[\[[^\]]+\]\]$|^!\[[^\]]*\]\([^)]+\)$/.test(l.trim())) && !!ctx;
}

/** `> [!cols]` with nested callouts → Notion columns (one column per nested quote). */
function convertColsCallout(b: QuoteBlock, ctx: ToNotionCtx): string {
	const cols: Block[][] = [];
	for (const child of b.children) {
		if (child.type === "quote" || cols.length === 0) cols.push([child]);
		else cols[cols.length - 1].push(child);
	}
	if (cols.length < 2) return convertBlocksToNotion(b.children, ctx);
	return `<columns>\n${cols.map((c) => `<column>\n${convertBlocksToNotion(c, ctx) || "<p />"}\n</column>`).join("\n")}\n</columns>`;
}

function capitalize(s: string): string {
	return s ? s[0].toUpperCase() + s.slice(1) : s;
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function convertList(b: ListBlock, ctx: ToNotionCtx): string {
	const out: string[] = [];
	b.items.forEach((item, idx) => {
		const marker = b.ordered ? `${b.start + idx}.` : "-";
		const task = item.task !== null ? (item.task === "x" ? "[x] " : "[ ] ") : "";
		const kids = [...item.children];
		let first = "";
		if (kids.length && kids[0].type === "paragraph") {
			const p = kids.shift() as { text: string };
			const media = p.text.split("\n").map((l) => mediaLine(l.trim(), ctx));
			if (media.every((x) => x !== null)) {
				// Images inside a list item become children of an empty item.
				const rest = convertBlocksToNotion(kids, ctx);
				const childText = [(media).join("\n\n"), rest].filter(Boolean).join("\n\n");
				out.push(`${marker} ${task}`.trimEnd());
				out.push(indent(childText, marker.length + 1));
				return;
			}
			first = inline(p.text, ctx);
		}
		const pad = marker.length + 1;
		out.push(`${marker} ${task}${indentContinuation(first, pad)}`.trimEnd());
		const rest = convertBlocksToNotion(kids, ctx);
		if (rest) out.push(indent(rest, pad));
	});
	return out.join("\n");
}

function indent(s: string, n: number): string {
	const pad = " ".repeat(n);
	return s
		.split("\n")
		.map((l) => (l ? pad + l : l))
		.join("\n");
}

/** Continuation lines of a list item's first paragraph must be indented too. */
function indentContinuation(s: string, n: number): string {
	const [first, ...rest] = s.split("\n");
	if (!rest.length) return first;
	return [first, ...rest.map((l) => " ".repeat(n) + l)].join("\n");
}

// ---------------------------------------------------------------------------
// Raw HTML blocks
// ---------------------------------------------------------------------------

function convertHtmlBlock(raw: string, ctx: ToNotionCtx): string {
	if (!raw.trim()) return "";
	const details = /^<details[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>\s*$/i.exec(raw.trim());
	if (details) {
		const inner = parseBlocks(details[2].trim(), "obsidian");
		return containerWithTitle("toggle", {}, inner, ctx, details[1].trim());
	}
	const text = raw
		.replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, "\n")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<[^>]+>/g, "")
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean)
		.join("\n");
	return text ? inline(text, ctx) : "";
}

export { fullyBold };
