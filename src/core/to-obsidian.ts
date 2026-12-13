// Notion-flavoured Markdown → Obsidian Markdown (block level).

import type { Block, ListBlock, TableBlock, TagBlock } from "./ast";
import {
	CALLOUT_STYLES, calloutStyle, calloutTypeForColor, calloutTypeForIcon, NOTION_BG_HEX, NOTION_TEXT_HEX,
	parseNotionColor, PTB_BG_HEX, toObsidianLang,
} from "./colors";
import { fullyBold, notionInlineToObsidian, ToObsidianInlineCtx } from "./inline";
import { parseBlocks } from "./parser";
import { longestRun } from "./util";
import { RAW_MARKER } from "./to-notion";

export interface AssetRef {
	kind: "image" | "file" | "pdf" | "video" | "audio";
	url: string;
	caption: string;
}

export interface ToObsidianCtx extends ToObsidianInlineCtx {
	/** Return the Obsidian embed/link for a Notion-hosted or external file. */
	resolveAsset(ref: AssetRef): string;
	/** Link for a child page / database block. */
	resolvePage(url: string, title: string, kind: "page" | "database"): string;
}

const MEDIA_TAGS = new Set(["image", "file", "pdf", "video", "audio"]);
const RAW_TAGS = new Set([
	"table-of-contents", "unknown", "custom-block", "meeting-notes", "tabs", "mail", "folder",
	"external_object_instance", "breadcrumb", "template", "synced-block-reference", "link-to-page",
]);

export interface ObsidianConverted {
	chunks: string[];
	sources: string[];
}

export function notionToObsidian(markdown: string, ctx: ToObsidianCtx): ObsidianConverted {
	const blocks = parseBlocks(markdown, "notion");
	return { chunks: blocks.map((b) => convertBlock(b, ctx)), sources: blocks.map((b) => b.raw) };
}

/** Collect all media references (so the engine can download them first). */
export function collectAssets(markdown: string): AssetRef[] {
	const out: AssetRef[] = [];
	const walk = (blocks: Block[]) => {
		for (const b of blocks) {
			if (b.type === "paragraph") {
				const m = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?\)$/.exec(b.text.trim());
				if (m) out.push({ kind: "image", url: m[2], caption: m[1] });
			} else if (b.type === "tag") {
				if (MEDIA_TAGS.has(b.name) && b.attrs.source) out.push({ kind: b.name as AssetRef["kind"], url: b.attrs.source, caption: b.title });
				walk(b.children);
			} else if (b.type === "quote") walk(b.children);
			else if (b.type === "list") b.items.forEach((i) => walk(i.children));
			else if (b.type === "columns") b.columns.forEach((c) => walk(c.children));
		}
	};
	walk(parseBlocks(markdown, "notion"));
	return out;
}

function inline(text: string, ctx: ToObsidianCtx): string {
	return notionInlineToObsidian(text, { ...ctx, mode: "block" });
}

function wrapColor(text: string, color: string | undefined): string {
	const c = parseNotionColor(color);
	if (!c || !text.trim()) return text;
	if (c.bg && c.name === "yellow") return `==${text}==`;
	if (c.bg) return `<span style="background-color:${NOTION_BG_HEX[c.name]}">${text}</span>`;
	return `<span style="color:${NOTION_TEXT_HEX[c.name]}">${text}</span>`;
}

export function convertBlocks(blocks: Block[], ctx: ToObsidianCtx): string {
	return blocks.map((b) => convertBlock(b, ctx)).filter((s) => s !== "").join("\n\n");
}

function prefixLines(s: string, prefix: string): string {
	return s
		.split("\n")
		.map((l) => (l ? `${prefix}${l}` : prefix.trimEnd()))
		.join("\n");
}

function rawComment(raw: string): string {
	return `%%${RAW_MARKER}\n${raw.trim()}\n%%`;
}

function convertBlock(b: Block, ctx: ToObsidianCtx): string {
	switch (b.type) {
		case "heading":
			return `${"#".repeat(b.level)} ${inline(b.text, ctx)}`;
		case "paragraph": {
			const media = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?\)$/.exec(b.text.trim());
			if (media) return ctx.resolveAsset({ kind: "image", url: media[2], caption: media[1] });
			return inline(b.text, ctx);
		}
		case "hr":
			return "---";
		case "code": {
			const fence = "`".repeat(Math.max(3, longestRun(b.body, "`") + 1));
			return `${fence}${toObsidianLang(b.info)}\n${b.body}\n${fence}`;
		}
		case "math":
			return `$$\n${b.body}\n$$`;
		case "table":
			return convertTable(b, ctx);
		case "quote": {
			const inner = convertBlocks(b.children, ctx);
			return prefixLines(inner, "> ");
		}
		case "list":
			return convertList(b, ctx);
		case "tag":
			return convertTag(b, ctx);
		case "comment":
		case "html":
		case "footdef":
		case "columns":
			return b.raw;
	}
	return "";
}

function convertTag(b: TagBlock, ctx: ToObsidianCtx): string {
	const name = b.name;
	if (MEDIA_TAGS.has(name)) {
		const url = b.attrs.source ?? b.attrs.src ?? "";
		if (!url) return "";
		return ctx.resolveAsset({ kind: name as AssetRef["kind"], url, caption: inline(b.title, ctx) });
	}
	if (RAW_TAGS.has(name)) return rawComment(b.raw);
	switch (name) {
		case "empty-block":
			return "";
		case "p": {
			if (b.selfClosing || (!b.title && !b.children.length)) return "";
			const text = wrapColor(inline(b.title, ctx), b.attrs.color);
			const rest = convertBlocks(b.children, ctx);
			return [text, rest].filter(Boolean).join("\n\n");
		}
		case "h1":
		case "h2":
		case "h3":
		case "h4": {
			const level = parseInt(name.slice(1), 10);
			const head = `${"#".repeat(level)} ${wrapColor(inline(b.title, ctx), b.attrs.color)}`;
			const rest = convertBlocks(b.children, ctx);
			return [head, rest].filter(Boolean).join("\n\n");
		}
		case "quote": {
			const c = parseNotionColor(b.attrs.color);
			const title = inline(b.title, ctx);
			const body = [title, convertBlocks(b.children, ctx)].filter(Boolean).join("\n\n");
			if (!c) return prefixLines(body, "> ");
			return `> [!quote|${c.bg ? "bg" : "fg"}-${c.name}]\n${prefixLines(body, "> ")}`;
		}
		case "callout":
			return convertCallout(b, ctx);
		case "toggle": {
			if (b.attrs.heading && /^h[1-4]$/.test(b.attrs.heading)) {
				const level = parseInt(b.attrs.heading.slice(1), 10);
				const head = `${"#".repeat(level)} ${wrapColor(inline(b.title, ctx), b.attrs.color)}`;
				const rest = convertBlocks(b.children, ctx);
				return [head, rest].filter(Boolean).join("\n\n");
			}
			const c = parseNotionColor(b.attrs.color);
			const type = c ? calloutTypeForColor(c.name) : "note";
			const style = CALLOUT_STYLES[type];
			const fold = c ? style.fold : "+";
			const title = inline(b.title, ctx).replace(/\n/g, " ");
			const body = convertBlocks(b.children, ctx);
			return `> [!${type}]${fold} ${title}`.trimEnd() + (body ? `\n${prefixLines(body, "> ")}` : "");
		}
		case "columns": {
			const cols = b.children.filter((c): c is TagBlock => c.type === "tag" && c.name === "column");
			if (!cols.length) return convertBlocks(b.children, ctx);
			const parts: string[] = ["%% col-start %%"];
			for (const col of cols) {
				const ratio = col.attrs.ratio ? Math.round(parseFloat(col.attrs.ratio)) : undefined;
				parts.push(`%% col-break${ratio ? `:${ratio}` : ""} %%`);
				const inner = convertBlocks(col.children, ctx);
				if (inner) parts.push(inner, "");
			}
			if (parts[parts.length - 1] === "") parts.pop();
			parts.push("%% col-end %%");
			return parts.join("\n");
		}
		case "column":
			return convertBlocks(b.children, ctx);
		case "ul":
		case "ol":
			return convertXmlList(b, ctx);
		case "li":
			return convertXmlList({ ...b, name: "ul", children: [b] }, ctx);
		case "todo": {
			const checked = b.attrs.checked === "true";
			const text = wrapColor(inline(b.title, ctx), b.attrs.color);
			const kids = convertBlocks(b.children, ctx);
			return `- [${checked ? "x" : " "}] ${text}` + (kids ? `\n${indentTab(kids)}` : "");
		}
		case "equation":
			return `$$\n${b.title || b.inner.trim()}\n$$`;
		case "page":
		case "database":
			return ctx.resolvePage(b.attrs.url ?? "", b.title, name);
		case "bookmark": {
			const url = b.attrs.source ?? b.attrs.url ?? "";
			return url ? `[${b.title ? inline(b.title, ctx) : url}](${url})` : "";
		}
		case "embed": {
			const url = b.attrs.source ?? b.attrs.url ?? "";
			return url ? `![${b.title ? inline(b.title, ctx) : ""}](${url})` : "";
		}
		case "synced-block":
			return convertBlocks(b.children, ctx);
		case "details":
			return `> [!note]+ ${inline(b.title, ctx)}\n${prefixLines(convertBlocks(b.children, ctx), "> ")}`;
	}
	return rawComment(b.raw);
}

function convertCallout(b: TagBlock, ctx: ToObsidianCtx): string {
	const icon = (b.attrs.icon ?? "").trim();
	const c = parseNotionColor(b.attrs.color);
	const isEmojiIcon = icon && !/^(https?:|\/)/.test(icon);
	// Default icons decide the type; a custom icon keeps "note" (+ colour token) so it round-trips.
	const type = calloutTypeForIcon(isEmojiIcon ? icon : undefined) ?? (isEmojiIcon ? "note" : c ? calloutTypeForColor(c.name) : "note");
	const style = calloutStyle(type)!;
	const meta: string[] = [];
	if (c && c.name !== style.color) meta.push(c.bg ? c.name : `fg-${c.name}`);
	if (!c && style.color !== "gray") meta.push("gray");
	let titleText = inline(b.title, ctx);
	let headTitle = isEmojiIcon ? icon : "";
	const bold = fullyBold(titleText);
	const body: string[] = [];
	if (bold !== null && b.children.length) {
		const iconIsDefault = isEmojiIcon && icon.replace(/\ufe0f/g, "") === style.icon.replace(/\ufe0f/g, "");
		headTitle = [iconIsDefault ? "" : headTitle, bold].filter(Boolean).join(" ");
		titleText = "";
	}
	if (titleText) body.push(titleText);
	const rest = convertBlocks(b.children, ctx);
	if (rest) body.push(rest);
	const header = `> [!${type}${meta.length ? `|${meta.join("|")}` : ""}]${headTitle ? ` ${headTitle}` : ""}`;
	const content = body.join("\n\n");
	return content ? `${header}\n${prefixLines(content, "> ")}` : header;
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function indentTab(s: string): string {
	return s
		.split("\n")
		.map((l) => (l ? `\t${l}` : l))
		.join("\n");
}

function convertList(b: ListBlock, ctx: ToObsidianCtx): string {
	const lines: string[] = [];
	b.items.forEach((item, idx) => {
		const marker = b.ordered ? `${b.start + idx}.` : "-";
		const task = item.task !== null ? `[${item.task === "x" ? "x" : " "}] ` : "";
		const kids = [...item.children];
		let first = "";
		if (kids.length && kids[0].type === "paragraph") {
			const p = kids.shift() as { text: string };
			first = inline(p.text, ctx);
		}
		const firstLines = first.split("\n");
		lines.push(`${marker} ${task}${firstLines[0]}`.trimEnd());
		for (const extra of firstLines.slice(1)) lines.push(`\t${extra}`);
		const rest = convertBlocks(kids, ctx);
		if (rest) lines.push(indentTab(rest));
	});
	return lines.join("\n");
}

function convertXmlList(b: TagBlock, ctx: ToObsidianCtx): string {
	const ordered = b.name === "ol";
	const lines: string[] = [];
	let n = 1;
	for (const li of b.children) {
		if (li.type !== "tag" || li.name !== "li") {
			const s = convertBlock(li, ctx);
			if (s) lines.push(s);
			continue;
		}
		const marker = ordered ? `${n++}.` : "-";
		const text = wrapColor(inline(li.title, ctx), li.attrs.color);
		const textLines = text.split("\n");
		lines.push(`${marker} ${textLines[0]}`.trimEnd());
		for (const extra of textLines.slice(1)) lines.push(`\t${extra}`);
		const kids = convertBlocks(li.children, ctx);
		if (kids) lines.push(indentTab(kids));
	}
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

function cellColorSpan(text: string, color: string | undefined, width?: number): string {
	const c = parseNotionColor(color);
	if (!c && !width) return text;
	const attrs: string[] = ['class="ptb"'];
	if (width) attrs.push(`data-w="${width}"`);
	if (c) {
		attrs.push(c.bg ? `style="background:${PTB_BG_HEX[c.name]}"` : `style="color:${NOTION_TEXT_HEX[c.name]}"`);
	}
	return `<span ${attrs.join(" ")}>${text}</span>`;
}

function convertTable(b: TableBlock, ctx: ToObsidianCtx): string {
	const cols = Math.max(1, ...b.rows.map((r) => r.length));
	const cellText = (t: string) => notionInlineToObsidian(t, { ...ctx, mode: "table" }).replace(/\n/g, "<br>");
	const rows = b.rows.map((r, ri) =>
		Array.from({ length: cols }, (_, ci) => {
			const raw = r[ci] ?? "";
			const color = b.cellColors?.[ri]?.[ci] ?? b.rowColors?.[ri] ?? b.colColors?.[ci];
			const width = ri === 0 ? b.colWidths?.[ci] : undefined;
			return cellColorSpan(cellText(raw), color, width);
		}),
	);
	if (!rows.length) return "";
	const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
	const delim = `| ${Array.from({ length: cols }, (_, i) => {
		const a = b.align[i];
		return a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---";
	}).join(" | ")} |`;
	// Markdown tables always have a header row; Notion tables without one use the first row.
	return [line(rows[0]), delim, ...rows.slice(1).map(line)].join("\n");
}
