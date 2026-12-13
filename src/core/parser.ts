// Line-based Markdown block parser for two dialects:
//  - "obsidian": CommonMark + GFM tables + callouts + %% comments + $$ math + footnotes
//  - "notion":   Notion-flavoured Markdown (CommonMark + GFM + Notion XML block tags)
// The parser keeps the exact source of each block in `raw`, which the sync engine
// uses to reproduce unchanged blocks byte-for-byte.

import type { Block, CalloutHeader, ColumnsBlock, ListItem, TableBlock } from "./ast";
import { indentWidth, isBlank, parseAttrs, stripColumns } from "./util";

export type Dialect = "obsidian" | "notion";

const RE_FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const RE_ATX = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*?)(?:[ \t]+#+[ \t]*)?$/;
const RE_HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const RE_SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const RE_QUOTE = /^ {0,3}>/;
const RE_BULLET = /^( *)([-*+])([ \t]+|$)/;
const RE_ORDERED = /^( *)(\d{1,9})([.)])([ \t]+|$)/;
const RE_TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const RE_FOOTDEF = /^\[\^([^\]\s]+)\]:[ \t]?(.*)$/;
const RE_COL_MARKER = /^\s*%%\s*col-(start|break|end)(?:\s*:(.*?))?\s*%%\s*$/;
const RE_HTML_BLOCK = /^ {0,3}<\/?(div|details|summary|table|thead|tbody|tr|td|th|p|center|iframe|figure|figcaption|section|aside|article|blockquote|pre|ul|ol|li|h[1-6]|img|video|audio|hr|dl|dt|dd|style|script|svg|form|nav|header|footer|main|object|embed)(\s|>|\/>|$)/i;

/** Notion XML block tags that hold content until a closing tag. */
const NOTION_CONTAINERS = new Set([
	"callout", "toggle", "quote", "columns", "column", "synced-block", "synced-block-reference", "ul", "ol", "li",
	"p", "h1", "h2", "h3", "h4", "table", "meeting-notes", "tabs", "tab", "todo", "mail", "details",
	"meeting-notes-section-notes", "meeting-notes-section-summary", "meeting-notes-section-transcript",
]);
/** Notion XML tags that are a whole block on a single line. */
const NOTION_SINGLE = new Set([
	"page", "database", "image", "file", "pdf", "video", "audio", "bookmark", "embed", "table-of-contents",
	"unknown", "empty-block", "equation", "folder", "custom-block", "external_object_instance", "breadcrumb",
	"template", "link-to-page", "child-page", "child-database",
]);

function isFenceStart(line: string): RegExpExecArray | null {
	const m = RE_FENCE.exec(line);
	if (!m) return null;
	if (m[2][0] === "`" && m[3].includes("`")) return null;
	return m;
}

function notionTagName(line: string): string | null {
	const m = /^\s*<([a-z][a-z0-9_-]*)(?=[\s>/]|$)/i.exec(line);
	if (!m) return null;
	const name = m[1].toLowerCase();
	return NOTION_CONTAINERS.has(name) || NOTION_SINGLE.has(name) ? name : null;
}

/** Does this line start a new block (and therefore interrupt a paragraph)? */
function startsBlock(line: string, dialect: Dialect, next?: string): boolean {
	if (isBlank(line)) return true;
	if (RE_ATX.test(line) || isFenceStart(line) || RE_QUOTE.test(line) || RE_HR.test(line)) return true;
	const b = RE_BULLET.exec(line);
	if (b && b[1].length < 4 && b[3] && line.slice(b[0].length).trim() !== "") return true;
	const o = RE_ORDERED.exec(line);
	if (o && o[1].length < 4 && o[2] === "1" && o[4] && line.slice(o[0].length).trim() !== "") return true;
	if (/^ {0,3}\$\$/.test(line)) return true;
	if (next !== undefined && line.includes("|") && RE_TABLE_DELIM.test(next) && next.includes("-")) return true;
	if (dialect === "obsidian") {
		if (/^\s*%%/.test(line)) return true;
		if (RE_HTML_BLOCK.test(line)) return true;
	} else if (notionTagName(line)) return true;
	return false;
}

function parseCalloutHeader(firstLine: string): CalloutHeader | null {
	const m = /^\[!([^\]|]+)(?:\|([^\]]*))?\]([+-]?)(?:[ \t]+(.*))?$/.exec(firstLine.trim());
	if (!m) return null;
	return { type: m[1].trim(), meta: (m[2] ?? "").trim(), fold: (m[3] ?? "") as "" | "+" | "-", title: (m[4] ?? "").trim() };
}

export function splitTableRow(line: string): string[] {
	let s = line.trim();
	if (s.startsWith("|")) s = s.slice(1);
	if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
	const cells: string[] = [];
	let cur = "";
	let inCode = 0;
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === "\\" && s[i + 1] === "|") {
			cur += "\\|";
			i++;
			continue;
		}
		if (ch === "`") {
			// Track code spans so pipes inside them are not cell separators.
			let n = 1;
			while (s[i + n] === "`") n++;
			if (inCode === 0) inCode = n;
			else if (inCode === n) inCode = 0;
			cur += "`".repeat(n);
			i += n - 1;
			continue;
		}
		if (ch === "|" && inCode === 0) {
			cells.push(cur.trim());
			cur = "";
			continue;
		}
		cur += ch;
	}
	cells.push(cur.trim());
	return cells;
}

function parseAlign(delim: string): (string | null)[] {
	return splitTableRow(delim).map((c) => {
		const l = c.startsWith(":"), r = c.endsWith(":");
		return l && r ? "center" : r ? "right" : l ? "left" : null;
	});
}

export function parseBlocks(text: string, dialect: Dialect): Block[] {
	const lines = text.split("\n");
	return groupColumns(parseLines(lines, dialect), dialect, lines);
}

function parseLines(lines: string[], dialect: Dialect): Block[] {
	const out: Block[] = [];
	let i = 0;
	const n = lines.length;
	let mark = 0;
	const stamp = () => {
		// Give every block produced since the last stamp its source line range.
		for (let k = mark; k < out.length; k++) {
			const b = out[k];
			if (b.ls === undefined) {
				b.ls = blockStart;
				let e = Math.min(i, n) - 1;
				while (e > blockStart && isBlank(lines[e])) e--;
				b.le = e;
			}
		}
		mark = out.length;
	};
	let blockStart = 0;

	while (i < n) {
		stamp();
		const line = lines[i];
		if (isBlank(line)) {
			i++;
			continue;
		}
		blockStart = i;

		// ---- fenced code -------------------------------------------------
		const fm = isFenceStart(line);
		if (fm) {
			const indent = fm[1].length;
			const fch = fm[2][0];
			const flen = fm[2].length;
			const body: string[] = [];
			let j = i + 1;
			let closed = false;
			for (; j < n; j++) {
				const cm = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(lines[j]);
				if (cm && cm[2][0] === fch && cm[2].length >= flen) {
					closed = true;
					break;
				}
				body.push(stripColumns(lines[j], indent));
			}
			const end = closed ? j : n - 1;
			out.push({ type: "code", info: fm[3].trim(), body: body.join("\n"), raw: lines.slice(i, end + 1).join("\n") });
			i = end + 1;
			continue;
		}

		// ---- display math --------------------------------------------------
		if (/^ {0,3}\$\$/.test(line)) {
			const t = line.trim();
			const single = /^\$\$(.+)\$\$$/.exec(t);
			if (single) {
				out.push({ type: "math", body: single[1].trim(), raw: line });
				i++;
				continue;
			}
			const body: string[] = [];
			const first = t.slice(2);
			if (first.trim()) body.push(first);
			let j = i + 1;
			let closed = false;
			for (; j < n; j++) {
				const tl = lines[j].trim();
				if (tl.endsWith("$$")) {
					const before = tl.slice(0, -2);
					if (before.trim()) body.push(before);
					closed = true;
					break;
				}
				body.push(lines[j]);
			}
			const end = closed ? j : n - 1;
			out.push({ type: "math", body: body.join("\n").trim(), raw: lines.slice(i, end + 1).join("\n") });
			i = end + 1;
			continue;
		}

		// ---- Obsidian comments (%% ... %%) incl. column markers -------------
		if (dialect === "obsidian" && /^\s*%%/.test(line)) {
			const t = line.trim();
			if (t.length > 2 && t.endsWith("%%") && t !== "%%") {
				out.push({ type: "comment", body: t.slice(2, -2).trim(), raw: line });
				i++;
				continue;
			}
			let j = i + 1;
			for (; j < n; j++) if (lines[j].includes("%%")) break;
			const end = Math.min(j, n - 1);
			const raw = lines.slice(i, end + 1).join("\n");
			out.push({ type: "comment", body: raw.trim().replace(/^%%/, "").replace(/%%$/, "").trim(), raw });
			i = end + 1;
			continue;
		}

		// ---- Notion XML tags ---------------------------------------------
		if (dialect === "notion") {
			const name = notionTagName(line);
			if (name) {
				const res = parseNotionTag(lines, i, name);
				out.push(res.block);
				i = res.next;
				continue;
			}
		}

		// ---- ATX heading ---------------------------------------------------
		const hm = RE_ATX.exec(line);
		if (hm) {
			out.push({ type: "heading", level: hm[1].length, text: hm[2].trim(), raw: line });
			i++;
			continue;
		}

		// ---- horizontal rule ----------------------------------------------
		if (RE_HR.test(line)) {
			out.push({ type: "hr", raw: line });
			i++;
			continue;
		}

		// ---- table ---------------------------------------------------------
		if (line.includes("|") && i + 1 < n && RE_TABLE_DELIM.test(lines[i + 1]) && lines[i + 1].includes("-")) {
			const header = splitTableRow(line);
			const align = parseAlign(lines[i + 1]);
			const rows: string[][] = [header];
			let j = i + 2;
			for (; j < n; j++) {
				if (isBlank(lines[j]) || !lines[j].includes("|")) break;
				if (dialect === "notion" && notionTagName(lines[j])) break;
				rows.push(splitTableRow(lines[j]));
			}
			const block: TableBlock = { type: "table", rows, header: true, align, raw: lines.slice(i, j).join("\n") };
			out.push(block);
			i = j;
			continue;
		}

		// ---- block quote / callout ----------------------------------------
		if (RE_QUOTE.test(line)) {
			const inner: string[] = [];
			let j = i;
			let lazyOk = false;
			let inFence = false;
			for (; j < n; j++) {
				const l = lines[j];
				if (RE_QUOTE.test(l)) {
					const stripped = l.replace(/^ {0,3}>[ \t]?/, "");
					inner.push(stripped);
					if (isFenceStart(stripped)) inFence = !inFence;
					lazyOk = !inFence && !isBlank(stripped) && !RE_ATX.test(stripped) && !isFenceStart(stripped) &&
						!/^\[![^\]]+\]/.test(stripped.trim()) && !/^ {0,3}\$\$/.test(stripped);
					continue;
				}
				// Lazy continuation of a paragraph inside the quote.
				if (lazyOk && !isBlank(l) && !startsBlock(l, dialect, lines[j + 1]) && !RE_COL_MARKER.test(l)) {
					inner.push(l);
					continue;
				}
				break;
			}
			let callout: CalloutHeader | null = null;
			let content = inner;
			if (dialect === "obsidian" && inner.length) {
				callout = parseCalloutHeader(inner[0]);
				if (callout) content = inner.slice(1);
			}
			out.push({
				type: "quote",
				callout,
				children: parseLines(content, dialect),
				raw: lines.slice(i, j).join("\n"),
			});
			i = j;
			continue;
		}

		// ---- lists --------------------------------------------------------
		const lm = RE_BULLET.exec(line) ?? RE_ORDERED.exec(line);
		if (lm && indentWidth(line) < 4) {
			const res = parseList(lines, i, dialect);
			out.push(res.block);
			i = res.next;
			continue;
		}

		// ---- footnote definition (Obsidian) --------------------------------
		if (dialect === "obsidian") {
			const fd = RE_FOOTDEF.exec(line);
			if (fd) {
				const body = [fd[2]];
				let j = i + 1;
				for (; j < n; j++) {
					if (isBlank(lines[j])) {
						if (j + 1 < n && indentWidth(lines[j + 1]) >= 4) {
							body.push("");
							continue;
						}
						break;
					}
					if (indentWidth(lines[j]) >= 4) body.push(lines[j].trim());
					else if (!startsBlock(lines[j], dialect, lines[j + 1]) && !RE_FOOTDEF.test(lines[j])) body.push(lines[j].trim());
					else break;
				}
				out.push({ type: "footdef", id: fd[1], text: body.join("\n").trim(), raw: lines.slice(i, j).join("\n") });
				i = j;
				continue;
			}
			// ---- raw HTML block -------------------------------------------
			if (RE_HTML_BLOCK.test(line)) {
				let j = i + 1;
				while (j < n && !isBlank(lines[j])) j++;
				out.push({ type: "html", raw: lines.slice(i, j).join("\n") });
				i = j;
				continue;
			}
		}

		// ---- paragraph (+ setext heading) ---------------------------------
		const para: string[] = [line];
		let j = i + 1;
		let setext = 0;
		for (; j < n; j++) {
			const l = lines[j];
			if (isBlank(l)) break;
			const st = RE_SETEXT.exec(l);
			if (st && para.length) {
				setext = st[1][0] === "=" ? 1 : 2;
				j++;
				break;
			}
			if (startsBlock(l, dialect, lines[j + 1])) break;
			para.push(l);
		}
		if (setext) {
			out.push({ type: "heading", level: setext, text: para.map((p) => p.trim()).join(" "), raw: lines.slice(i, j).join("\n") });
		} else {
			out.push({ type: "paragraph", text: para.map((p) => p.replace(/^[ \t]+/, "")).join("\n"), raw: lines.slice(i, j).join("\n") });
		}
		i = j;
	}
	stamp();
	return out;
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function parseList(lines: string[], start: number, dialect: Dialect): { block: Block; next: number } {
	const n = lines.length;
	const first = lines[start];
	const ordered = !RE_BULLET.test(first);
	const om = RE_ORDERED.exec(first);
	const startNum = om ? parseInt(om[2], 10) : 1;
	const items: ListItem[] = [];
	let i = start;
	const baseIndent = indentWidth(first);

	while (i < n) {
		const line = lines[i];
		const bm = RE_BULLET.exec(line);
		const omm = RE_ORDERED.exec(line);
		const m = bm ?? omm;
		if (!m) break;
		const ind = indentWidth(line);
		if (ind < baseIndent - 1 || ind >= baseIndent + 4) break;
		if (!!bm === ordered) break; // switched list type → new list
		// Content column.
		const markerEnd = m[0].length;
		const afterMarker = line.slice(markerEnd);
		let spaces = m[0].length - (m[1].length + (bm ? 1 : omm![2].length + 1));
		if (spaces > 4 || afterMarker.trim() === "") spaces = 1;
		const contentCol = ind + (bm ? 1 : omm![2].length + 1) + Math.max(spaces, 1);
		const itemLines: string[] = [line.slice(markerEnd)];
		let j = i + 1;
		let lastBlank = false;
		let inFence = isFenceStart(itemLines[0]) !== null;
		for (; j < n; j++) {
			const l = lines[j];
			if (inFence) {
				itemLines.push(stripColumns(l, contentCol));
				if (/^\s*(`{3,}|~{3,})\s*$/.test(l)) inFence = false;
				continue;
			}
			if (isBlank(l)) {
				itemLines.push("");
				lastBlank = true;
				continue;
			}
			const w = indentWidth(l);
			if (w >= contentCol || (w >= baseIndent + 2 && w > ind && (RE_BULLET.test(stripColumns(l, ind)) || RE_ORDERED.test(stripColumns(l, ind))))) {
				const stripped = stripColumns(l, Math.min(w, contentCol));
				itemLines.push(stripped);
				if (isFenceStart(stripped)) inFence = true;
				lastBlank = false;
				continue;
			}
			// Sibling item?
			if ((RE_BULLET.test(l) || RE_ORDERED.test(l)) && w < contentCol) break;
			// Lazy continuation of the item's paragraph.
			if (!lastBlank && !startsBlock(l, dialect, lines[j + 1])) {
				itemLines.push(l.trim());
				continue;
			}
			break;
		}
		// Trim trailing blank lines of the item.
		let end = j;
		while (itemLines.length && isBlank(itemLines[itemLines.length - 1])) {
			itemLines.pop();
			end--;
		}
		let task: string | null = null;
		const tm = /^\[([ xX\-/<>!?*])\][ \t]+|^\[([ xX\-/<>!?*])\]$/.exec(itemLines[0] ?? "");
		if (tm) {
			task = (tm[1] ?? tm[2]).toLowerCase() === "x" ? "x" : tm[1] ?? tm[2];
			itemLines[0] = itemLines[0].slice(tm[0].length);
		}
		items.push({ task, children: parseLines(itemLines, dialect) });
		i = j;
		// Skip blank lines between items, but only if the list continues.
		let k = i;
		while (k < n && isBlank(lines[k])) k++;
		if (k < n && (RE_BULLET.test(lines[k]) || RE_ORDERED.test(lines[k])) && Math.abs(indentWidth(lines[k]) - baseIndent) < 2) {
			const nextIsBullet = RE_BULLET.test(lines[k]);
			if (nextIsBullet !== ordered) i = k;
			else break;
		} else break;
		void end;
	}
	// Drop trailing blank lines from the raw text.
	let last = i;
	while (last > start && isBlank(lines[last - 1])) last--;
	return {
		block: { type: "list", ordered, start: startNum, items, raw: lines.slice(start, last).join("\n") },
		next: i,
	};
}

// ---------------------------------------------------------------------------
// Notion XML tags
// ---------------------------------------------------------------------------

function parseNotionTag(lines: string[], start: number, name: string): { block: Block; next: number } {
	const n = lines.length;
	const line = lines[start];
	const trimmed = line.trim();
	const openRe = new RegExp(`^<${escapeRe(name)}((?:\\s+[^>]*?)?)\\s*(/?)>`, "i");
	const om = openRe.exec(trimmed);
	if (!om) {
		return { block: { type: "paragraph", text: trimmed, raw: line }, next: start + 1 };
	}
	const attrs = parseAttrs(om[1] ?? "");
	const rest = trimmed.slice(om[0].length);
	const closeTag = `</${name}>`;

	if (om[2] === "/") {
		return {
			block: { type: "tag", name, attrs, title: "", children: [], selfClosing: true, inner: "", raw: line },
			next: start + 1,
		};
	}
	// Whole element on one line: <page url="…">Title</page>
	if (rest.toLowerCase().endsWith(closeTag) && countOpen(rest, name) === 0) {
		const inner = rest.slice(0, rest.length - closeTag.length);
		return {
			block: { type: "tag", name, attrs, title: inner.trim(), children: [], selfClosing: false, inner, raw: line },
			next: start + 1,
		};
	}
	if (NOTION_SINGLE.has(name) && !rest.includes("<")) {
		// Single tags left unclosed – treat the rest of the line as the title.
		if (!lines.slice(start + 1).some((l) => l.trim().toLowerCase().includes(closeTag))) {
			return {
				block: { type: "tag", name, attrs, title: rest.trim(), children: [], selfClosing: false, inner: rest, raw: line },
				next: start + 1,
			};
		}
	}
	// Multi-line container: find the matching close tag (fence-aware, nesting-aware).
	let depth = 1;
	const innerLines: string[] = [];
	if (rest.trim()) innerLines.push(rest);
	let j = start + 1;
	let fence: { ch: string; len: number } | null = null;
	for (; j < n; j++) {
		const l = lines[j];
		if (fence) {
			const cm = /^\s*(`{3,}|~{3,})\s*$/.exec(l);
			if (cm && cm[1][0] === fence.ch && cm[1].length >= fence.len) fence = null;
			innerLines.push(l);
			continue;
		}
		const fm = isFenceStart(l.trimStart());
		if (fm) {
			fence = { ch: fm[2][0], len: fm[2].length };
			innerLines.push(l);
			continue;
		}
		depth += countOpen(l, name);
		const closes = countClose(l, name);
		if (depth - closes <= 0) {
			// Closing line; keep any text before the close tag.
			const idx = l.toLowerCase().lastIndexOf(closeTag);
			const before = l.slice(0, idx);
			if (before.trim()) innerLines.push(before);
			break;
		}
		depth -= closes;
		innerLines.push(l);
	}
	const end = Math.min(j, n - 1);
	const inner = innerLines.join("\n");
	const raw = lines.slice(start, end + 1).join("\n");

	if (name === "table") {
		return { block: parseHtmlTable(inner, attrs, raw), next: end + 1 };
	}
	// Title = leading lines until the first blank line; children = the rest.
	let k = 0;
	const titleLines: string[] = [];
	const childOnly = name === "columns" || name === "ul" || name === "ol" || name === "tabs" || name === "synced-block" ||
		name === "synced-block-reference" || name === "column" || name === "meeting-notes";
	if (!childOnly) {
		while (k < innerLines.length && !isBlank(innerLines[k]) && !notionTagName(innerLines[k]) && !isFenceStart(innerLines[k].trimStart())) {
			titleLines.push(innerLines[k]);
			k++;
		}
	}
	const children = parseLines(innerLines.slice(k), "notion");
	return {
		block: { type: "tag", name, attrs, title: titleLines.join("\n").trim(), children, selfClosing: false, inner, raw },
		next: end + 1,
	};
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOpen(line: string, name: string): number {
	const re = new RegExp(`<${escapeRe(name)}(?=[\\s>])([^>]*?)(/?)>`, "gi");
	let c = 0;
	let m: RegExpExecArray | null;
	while ((m = re.exec(line))) if (m[2] !== "/") c++;
	return c;
}

function countClose(line: string, name: string): number {
	const re = new RegExp(`</${escapeRe(name)}>`, "gi");
	return (line.match(re) ?? []).length;
}

/** Parse Notion's styled <table> markup into a TableBlock. */
export function parseHtmlTable(inner: string, attrs: Record<string, string>, raw: string): TableBlock {
	const rows: string[][] = [];
	const cellColors: (string | undefined)[][] = [];
	const rowColors: (string | undefined)[] = [];
	const colColors: (string | undefined)[] = [];
	const colWidths: (number | undefined)[] = [];
	const colRe = /<col\b([^>]*)\/?>/gi;
	let cm: RegExpExecArray | null;
	while ((cm = colRe.exec(inner))) {
		const a = parseAttrs(cm[1]);
		colColors.push(a.color || undefined);
		colWidths.push(a.width ? parseInt(a.width, 10) : undefined);
	}
	const trRe = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
	let tm: RegExpExecArray | null;
	while ((tm = trRe.exec(inner))) {
		const ra = parseAttrs(tm[1]);
		rowColors.push(ra.color || undefined);
		const cells: string[] = [];
		const colors: (string | undefined)[] = [];
		const tdRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>|<(td|th)\b([^>]*)\/>/gi;
		let dm: RegExpExecArray | null;
		while ((dm = tdRe.exec(tm[2]))) {
			const a = parseAttrs(dm[2] ?? dm[5] ?? "");
			colors.push(a.color || undefined);
			cells.push((dm[3] ?? "").replace(/^\s+|\s+$/g, "").replace(/\n+/g, "<br />"));
		}
		rows.push(cells);
		cellColors.push(colors);
	}
	return {
		type: "table",
		rows,
		cellColors,
		rowColors,
		colColors,
		colWidths,
		header: attrs["header-row"] === "true",
		headerColumn: attrs["header-column"] === "true",
		align: [],
		html: true,
		raw,
	};
}

// ---------------------------------------------------------------------------
// Obsidian multi-column markers → ColumnsBlock
// ---------------------------------------------------------------------------

function groupColumns(blocks: Block[], dialect: Dialect, lines?: string[]): Block[] {
	if (dialect !== "obsidian") return blocks;
	const out: Block[] = [];
	for (let i = 0; i < blocks.length; i++) {
		const b = blocks[i];
		if (b.type === "comment") {
			const m = RE_COL_MARKER.exec(b.raw);
			if (m && m[1] === "start") {
				// Find the matching col-end at this level.
				let j = i + 1;
				let depth = 1;
				for (; j < blocks.length; j++) {
					const bj = blocks[j];
					if (bj.type !== "comment") continue;
					const mj = RE_COL_MARKER.exec(bj.raw);
					if (!mj) continue;
					if (mj[1] === "start") depth++;
					else if (mj[1] === "end" && --depth === 0) break;
				}
				if (j >= blocks.length) {
					out.push(b);
					continue;
				}
				const inner = blocks.slice(i + 1, j);
				const cols: ColumnsBlock["columns"] = [];
				let cur: ColumnsBlock["columns"][number] | null = null;
				for (const ib of inner) {
					const mm = ib.type === "comment" ? RE_COL_MARKER.exec(ib.raw) : null;
					if (mm && mm[1] === "break") {
						cur = { opts: (mm[2] ?? "").trim(), ratio: parseRatio(mm[2]), children: [] };
						cols.push(cur);
						continue;
					}
					if (!cur) {
						cur = { opts: "", children: [] };
						cols.push(cur);
					}
					cur.children.push(ib);
				}
				const first = blocks[i], last = blocks[j];
				const raw = lines && first.ls !== undefined && last.le !== undefined
					? lines.slice(first.ls, last.le + 1).join("\n")
					: blocks.slice(i, j + 1).map((x) => x.raw).join("\n\n");
				out.push({ type: "columns", opts: (m[2] ?? "").trim(), columns: groupColumnsChildren(cols), raw, ls: first.ls, le: last.le });
				i = j;
				continue;
			}
		}
		out.push(b);
	}
	return out;
}

function groupColumnsChildren(cols: ColumnsBlock["columns"]): ColumnsBlock["columns"] {
	return cols.map((c) => ({ ...c, children: groupColumns(c.children, "obsidian") }));
}

function parseRatio(opts: string | undefined): number | undefined {
	if (!opts) return undefined;
	for (const part of opts.split(",")) {
		const p = part.trim();
		if (/^\d+(\.\d+)?$/.test(p)) return parseFloat(p);
		const w = /^w\s*:\s*(\d+)$/i.exec(p);
		if (w) return parseInt(w[1], 10);
	}
	return undefined;
}

/** Split a document into top-level block sources (used for lossless diffs). */
export function topLevelChunks(text: string, dialect: Dialect): string[] {
	return parseBlocks(text, dialect).map((b) => b.raw);
}
