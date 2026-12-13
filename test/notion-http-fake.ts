// A realistic HTTP-level fake of the Notion REST API (version 2026-12-01) for
// end-to-end tests of NotionApi + SyncEngine. It validates request bodies the
// way the real API does and re-serialises stored content the way Notion does
// (<b>/<i>/<s>/<code>, <br /> for line breaks, multi-line <td> tables, escaped
// underscores, fresh pre-signed file URLs on every read, child pages appended
// as <page> tags, minute-rounded timestamps).
//
// It deliberately does NOT reuse the plugin's own parser, so bugs in the
// plugin's understanding of Notion markdown are not mirrored here.

import type { HttpFn, HttpRequest, HttpResponse } from "../src/notion/api";

// ---------------------------------------------------------------------------
// Ids, time
// ---------------------------------------------------------------------------

let seed = 0x2c4f1948;
function rnd(): number {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff;
	return seed;
}
function hex(n: number): string {
	let s = "";
	while (s.length < n) s += (rnd() & 0xffff).toString(16).padStart(4, "0");
	return s.slice(0, n);
}
export function newId(): string {
	return hex(32);
}
export function dash(id: string): string {
	const c = id.replace(/-/g, "");
	return `${c.slice(0, 8)}-${c.slice(8, 12)}-${c.slice(12, 16)}-${c.slice(16, 20)}-${c.slice(20)}`;
}
export function undash(id: string): string {
	return id.replace(/-/g, "").toLowerCase();
}
function iso(ms: number, roundMinute = true): string {
	return new Date(roundMinute ? Math.floor(ms / 60000) * 60000 : ms).toISOString();
}

// ---------------------------------------------------------------------------
// Content model
// ---------------------------------------------------------------------------

type Src = { kind: "upload"; uploadId: string; name: string } | { kind: "external"; url: string };

export type FNode = { id: string } & (
	| { k: "para"; text: string }
	| { k: "heading"; level: number; text: string }
	| { k: "li"; kind: "bullet" | "num" | "todo"; checked?: boolean; start?: number; text: string; children: FNode[] }
	| { k: "quote"; text: string; children: FNode[] }
	| { k: "tag"; name: string; open: string; title: string; children: FNode[] }
	| { k: "table"; open: string; colgroup: string; rows: { attrs: string; cells: { attrs: string; text: string }[] }[] }
	| { k: "code"; raw: string }
	| { k: "eq"; raw: string }
	| { k: "hr" }
	| { k: "media"; kind: string; src: Src; caption: string; style: "md" | "tag" }
	| { k: "child"; kind: "page" | "database"; ref: string }
	| { k: "raw"; raw: string }
);

type Draft = FNode extends infer T ? (T extends { id: string } ? Omit<T, "id"> & { id?: string } : never) : never;

const CONTAINERS = new Set(["callout", "toggle", "quote", "columns", "column", "p", "h1", "h2", "h3", "h4", "details", "synced-block", "table"]);
const SINGLES = new Set(["page", "database", "image", "file", "pdf", "video", "audio", "bookmark", "embed", "table-of-contents", "unknown", "empty-block", "equation", "breadcrumb", "link-to-page"]);
const MEDIA = new Set(["image", "file", "pdf", "video", "audio"]);

function isBlank(l: string | undefined): boolean {
	return l === undefined || /^[ \t]*$/.test(l);
}
function indentWidth(l: string): number {
	let w = 0;
	for (const ch of l) {
		if (ch === " ") w++;
		else if (ch === "\t") w += 4 - (w % 4);
		else break;
	}
	return w;
}
function dedent(l: string, n: number): string {
	let w = 0, i = 0;
	while (i < l.length && w < n) {
		if (l[i] === " ") w++;
		else if (l[i] === "\t") w += 4 - (w % 4);
		else break;
		i++;
	}
	return l.slice(i);
}
function attrsOf(s: string): Record<string, string> {
	const out: Record<string, string> = {};
	const re = /([a-zA-Z_:][-\w:.]*)\s*=\s*"([^"]*)"/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(s))) out[m[1].toLowerCase()] = m[2].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&amp;/g, "&");
	return out;
}

const RE_FENCE = /^(\s{0,3})(`{3,}|~{3,})(.*)$/;
const RE_LI = /^(\s{0,3})([-*+]|(\d{1,9})[.)])([ \t]+|$)(.*)$/;
const RE_HEADING = /^\s{0,3}(#{1,6})[ \t]+(.*?)[ \t]*$/;
const RE_HR = /^\s{0,3}([-*_])([ \t]*\1){2,}[ \t]*$/;
const RE_DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function tagName(l: string): string | null {
	const m = /^\s*<([a-z][a-z0-9-]*)(?=[\s>/])/i.exec(l);
	if (!m) return null;
	const n = m[1].toLowerCase();
	return CONTAINERS.has(n) || SINGLES.has(n) ? n : null;
}
function startsBlock(l: string, next?: string): boolean {
	if (isBlank(l)) return true;
	if (RE_FENCE.test(l) || RE_HEADING.test(l) || RE_HR.test(l) || /^\s{0,3}>/.test(l) || /^\s{0,3}\$\$/.test(l)) return true;
	const li = RE_LI.exec(l);
	if (li && li[5].trim() !== "" && (!li[3] || li[3] === "1")) return true;
	if (tagName(l)) return true;
	if (next !== undefined && l.includes("|") && RE_DELIM.test(next) && next.includes("-")) return true;
	return false;
}

function splitRow(line: string): string[] {
	let s = line.trim();
	if (s.startsWith("|")) s = s.slice(1);
	if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
	const cells: string[] = [];
	let cur = "", code = 0;
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === "\\" && s[i + 1] === "|") {
			cur += "|";
			i++;
			continue;
		}
		if (ch === "`") code = code ? 0 : 1;
		if (ch === "|" && !code) {
			cells.push(cur.trim());
			cur = "";
			continue;
		}
		cur += ch;
	}
	cells.push(cur.trim());
	return cells;
}

/** Notion's inline re-serialisation of a piece of rich text. */
export function normInline(src: string): string {
	let s = src.replace(/\\\n/g, "\n").replace(/ {2,}\n/g, "\n").replace(/^[ \t]+|[ \t]+$/gm, "");
	const store: string[] = [];
	const put = (x: string) => `\u0001${store.push(x) - 1}\u0001`;
	s = s.replace(/<code>[\s\S]*?<\/code>/g, (m) => put(m));
	s = s.replace(/(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (_m, _f, inner: string) => put(`<code>${inner.replace(/^ (.*) $/, "$1")}</code>`));
	s = s.replace(/\\./g, (m) => put(m));
	s = s.replace(/(^|[^$])\$(?![\s$])([^$\n]+?)\$(?![$\d])/g, (m, pre: string, inner: string) => (/\s$/.test(inner) ? m : pre + put(`$${inner}$`)));
	s = s.replace(/<\/?[a-zA-Z][^<>\n]*>/g, (m) => put(m));
	s = s.replace(/\]\([^)\s]+\)/g, (m) => put(m));
	s = s.replace(/https?:\/\/[^\s<>"')\]]+/g, (m) => put(m));
	for (let k = 0; k < 3; k++) s = s.replace(/\*\*(?=[^\s*])([^*]*?[^\s*])\*\*/g, "<b>$1</b>");
	s = s.replace(/(^|[^\p{L}\p{N}_])__(?=\S)([^_]*?\S)__(?![\p{L}\p{N}_])/gu, "$1<b>$2</b>");
	s = s.replace(/~~(?=\S)([^~]*?\S)~~/g, "<s>$1</s>");
	s = s.replace(/(^|[^*\\])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, "$1<i>$2</i>");
	s = s.replace(/(^|[^\p{L}\p{N}_\\])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/gu, "$1<i>$2</i>");
	s = s.replace(/([\p{L}\p{N}])_(?=[\p{L}\p{N}])/gu, "$1\\_");
	// Notion annotations do not nest: <b>a <b>b</b></b> → <b>a b</b>.
	for (const t of ["b", "i", "s"]) {
		for (let k = 0; k < 3; k++) s = s.replace(new RegExp(`(<${t}>(?:(?!</${t}>).)*?)<${t}>((?:(?!<${t}>).)*?)</${t}>`, "g"), "$1$2");
	}
	s = s.replace(/\n/g, "<br />");
	for (let k = 0; k < 3 && s.includes("\u0001"); k++) s = s.replace(/\u0001(\d+)\u0001/g, (_m, n) => store[+n]);
	return s;
}

export function plainOf(text: string): string {
	return text
		.replace(/<br\s*\/?>/g, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/\\([\\`*_{}[\]()#+\-.!<>|~$])/g, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

const RE_SIGNED = /^https:\/\/prod-files-secure\.s3\.us-west-2\.amazonaws\.com\/[^/]+\/([0-9a-f-]{36})\/([^?\s)"]+)(\?[^\s)"]*)?$/;
const RE_KEYURL = /^notion-file:\/\/([0-9a-f]{32})\/([^\s)"]+)$/;

function srcOf(url: string, stats: { signedUrlsResent: number }): Src {
	const k = RE_KEYURL.exec(url);
	if (k) return { kind: "upload", uploadId: k[1], name: decodeURIComponent(k[2]) };
	const s = RE_SIGNED.exec(url);
	if (s) {
		stats.signedUrlsResent++;
		return { kind: "upload", uploadId: undash(s[1]), name: decodeURIComponent(s[2]) };
	}
	return { kind: "external", url };
}

interface ParseCtx {
	stats: { signedUrlsResent: number };
}

export function parseMd(text: string, ctx: ParseCtx): Draft[] {
	return parseLines(text.replace(/\r\n?/g, "\n").split("\n"), ctx);
}

function parseLines(lines: string[], ctx: ParseCtx): Draft[] {
	const out: Draft[] = [];
	let i = 0;
	const n = lines.length;
	while (i < n) {
		const l = lines[i];
		if (isBlank(l)) {
			i++;
			continue;
		}
		// fenced code
		const fm = RE_FENCE.exec(l);
		if (fm && !(fm[2][0] === "`" && fm[3].includes("`"))) {
			const ind = fm[1].length;
			let j = i + 1;
			for (; j < n; j++) {
				const cm = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(lines[j]);
				if (cm && cm[1][0] === fm[2][0] && cm[1].length >= fm[2].length) break;
			}
			const end = Math.min(j, n - 1);
			out.push({ k: "code", raw: lines.slice(i, end + 1).map((x) => dedent(x, ind)).join("\n") });
			i = end + 1;
			continue;
		}
		// equation
		if (/^\s{0,3}\$\$/.test(l)) {
			const t = l.trim();
			const one = /^\$\$(.+)\$\$$/.exec(t);
			if (one) {
				out.push({ k: "eq", raw: `$$\n${one[1].trim()}\n$$` });
				i++;
				continue;
			}
			const body: string[] = [];
			if (t.slice(2).trim()) body.push(t.slice(2));
			let j = i + 1;
			for (; j < n; j++) {
				const tl = lines[j].trim();
				if (tl.endsWith("$$")) {
					if (tl.slice(0, -2).trim()) body.push(tl.slice(0, -2));
					break;
				}
				body.push(lines[j]);
			}
			out.push({ k: "eq", raw: `$$\n${body.join("\n").trim()}\n$$` });
			i = Math.min(j, n - 1) + 1;
			continue;
		}
		// Notion XML tags
		const name = tagName(l);
		if (name) {
			const r = parseTag(lines, i, name, ctx);
			out.push(r.node);
			i = r.next;
			continue;
		}
		// heading
		const hm = RE_HEADING.exec(l);
		if (hm) {
			out.push({ k: "heading", level: Math.min(4, hm[1].length), text: normInline(hm[2].replace(/[ \t]+#+$/, "")) });
			i++;
			continue;
		}
		if (RE_HR.test(l)) {
			out.push({ k: "hr" });
			i++;
			continue;
		}
		// pipe table
		if (l.includes("|") && i + 1 < n && RE_DELIM.test(lines[i + 1]) && lines[i + 1].includes("-")) {
			const rows = [splitRow(l)];
			let j = i + 2;
			for (; j < n && !isBlank(lines[j]) && lines[j].includes("|") && !tagName(lines[j]); j++) rows.push(splitRow(lines[j]));
			const width = Math.max(...rows.map((r) => r.length));
			out.push({
				k: "table",
				open: '<table header-row="true">',
				colgroup: "",
				rows: rows.map((r) => ({ attrs: "", cells: Array.from({ length: width }, (_, c) => ({ attrs: "", text: normInline(r[c] ?? "") })) })),
			});
			i = j;
			continue;
		}
		// quote
		if (/^\s{0,3}>/.test(l)) {
			const inner: string[] = [];
			let j = i;
			for (; j < n && /^\s{0,3}>/.test(lines[j]); j++) inner.push(lines[j].replace(/^\s{0,3}>[ \t]?/, ""));
			const firstBlank = inner.findIndex((x) => isBlank(x));
			const head = firstBlank < 0 ? inner : inner.slice(0, firstBlank);
			const rest = firstBlank < 0 ? [] : inner.slice(firstBlank);
			out.push({ k: "quote", text: normInline(head.join("\n")), children: rest.length ? (parseLines(rest, ctx) as FNode[]) : [] });
			i = j;
			continue;
		}
		// list item (each item is its own Notion block)
		const lm = RE_LI.exec(l);
		if (lm) {
			const ind = lm[1].length;
			const marker = lm[2];
			let spaces = lm[4].length;
			if (spaces > 4 || spaces === 0) spaces = 1;
			const contentCol = ind + marker.length + spaces;
			let first = lm[5];
			let kind: "bullet" | "num" | "todo" = lm[3] ? "num" : "bullet";
			let checked: boolean | undefined;
			const task = /^\[([ xX])\](?:[ \t]+(.*)|$)/.exec(first);
			if (task && kind === "bullet") {
				kind = "todo";
				checked = task[1].toLowerCase() === "x";
				first = task[2] ?? "";
			}
			const textLines = first.trim() ? [first] : [];
			let j = i + 1;
			while (j < n && !isBlank(lines[j])) {
				const w = indentWidth(lines[j]);
				if (RE_LI.test(lines[j]) && w < contentCol) break; // sibling item
				const d = w >= contentCol ? dedent(lines[j], contentCol) : lines[j].trim();
				if (startsBlock(d, lines[j + 1])) break;
				textLines.push(d);
				j++;
			}
			const childLines: string[] = [];
			while (j < n) {
				const lj = lines[j];
				if (isBlank(lj)) {
					let k2 = j + 1;
					while (k2 < n && isBlank(lines[k2])) k2++;
					if (k2 < n && indentWidth(lines[k2]) >= contentCol) {
						for (; j < k2; j++) childLines.push("");
						continue;
					}
					break;
				}
				const w = indentWidth(lj);
				if (w >= contentCol || (w > ind && RE_LI.test(dedent(lj, w)))) {
					childLines.push(dedent(lj, Math.min(w, contentCol)));
					j++;
					continue;
				}
				break;
			}
			out.push({ k: "li", kind, checked, start: lm[3] ? parseInt(lm[3], 10) : undefined, text: normInline(textLines.join("\n")), children: parseLines(childLines, ctx) as FNode[] });
			i = j;
			continue;
		}
		// paragraph (image-only paragraphs are image blocks)
		const para = [l];
		let j = i + 1;
		for (; j < n && !startsBlock(lines[j], lines[j + 1]); j++) para.push(lines[j]);
		i = j;
		const im = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?\)$/.exec(para.join("\n").trim());
		if (im) {
			out.push({ k: "media", kind: "image", src: srcOf(im[2], ctx.stats), caption: normInline(im[1]), style: "md" });
			continue;
		}
		out.push({ k: "para", text: normInline(para.join("\n")) });
	}
	return out;
}

function parseTag(lines: string[], start: number, name: string, ctx: ParseCtx): { node: Draft; next: number } {
	const line = lines[start].trim();
	const om = new RegExp(`^<${name}((?:\\s+[^>]*?)?)\\s*(/?)>`, "i").exec(line);
	if (!om) return { node: { k: "raw", raw: line }, next: start + 1 };
	const attrs = attrsOf(om[1] ?? "");
	const rest = line.slice(om[0].length);
	const close = `</${name}>`;
	const openTag = `<${name}${om[1] ?? ""}>`;
	if (om[2] === "/") {
		if (MEDIA.has(name) && attrs.source) return { node: { k: "media", kind: name, src: srcOf(attrs.source, ctx.stats), caption: "", style: "tag" }, next: start + 1 };
		if (name === "empty-block") return { node: { k: "raw", raw: "<empty-block/>" }, next: start + 1 };
		return { node: { k: "raw", raw: line }, next: start + 1 };
	}
	if (rest.endsWith(close) && !rest.slice(0, -close.length).includes(`<${name}`)) {
		const inner = rest.slice(0, -close.length);
		if (name === "page" || name === "database") return { node: { k: "child", kind: name, ref: undash(/[0-9a-f]{32}|[0-9a-f-]{36}/i.exec(attrs.url ?? "")?.[0] ?? "") }, next: start + 1 };
		if (MEDIA.has(name) && attrs.source) return { node: { k: "media", kind: name, src: srcOf(attrs.source, ctx.stats), caption: normInline(inner), style: "tag" }, next: start + 1 };
		if (!CONTAINERS.has(name)) return { node: { k: "raw", raw: line }, next: start + 1 };
		return { node: { k: "tag", name, open: openTag, title: normInline(inner), children: [] }, next: start + 1 };
	}
	if (!CONTAINERS.has(name)) return { node: { k: "raw", raw: line }, next: start + 1 };
	// multi-line container
	let depth = 1;
	const inner: string[] = [];
	if (rest.trim()) inner.push(rest);
	let j = start + 1;
	let fence: string | null = null;
	for (; j < lines.length; j++) {
		const l = lines[j];
		if (fence) {
			if (new RegExp(`^\\s*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(l)) fence = null;
			inner.push(l);
			continue;
		}
		const f = /^\s*(`{3,}|~{3,})/.exec(l);
		if (f) {
			fence = f[1];
			inner.push(l);
			continue;
		}
		depth += (l.match(new RegExp(`<${name}(?=[\\s>])[^>]*?(?<!/)>`, "gi")) ?? []).length;
		depth -= (l.match(new RegExp(`</${name}>`, "gi")) ?? []).length;
		if (depth <= 0) {
			const before = l.slice(0, l.toLowerCase().lastIndexOf(close));
			if (before.trim()) inner.push(before);
			break;
		}
		inner.push(l);
	}
	const next = Math.min(j, lines.length - 1) + 1;
	if (name === "table") return { node: parseHtmlTable(openTag, inner.join("\n")), next };
	if (name === "columns" || name === "column" || name === "synced-block") {
		return { node: { k: "tag", name, open: openTag, title: "", children: parseLines(inner, ctx) as FNode[] }, next };
	}
	let k = 0;
	const title: string[] = [];
	if (inner[0]?.trim() === "<p />") {
		title.push("<p />");
		k = 1;
	} else {
		while (k < inner.length && !isBlank(inner[k]) && !tagName(inner[k]) && !RE_FENCE.test(inner[k])) title.push(inner[k++]);
	}
	const titleText = title[0] === "<p />" ? "<p />" : normInline(title.join("\n"));
	return { node: { k: "tag", name, open: openTag, title: titleText, children: parseLines(inner.slice(k), ctx) as FNode[] }, next };
}

function parseHtmlTable(open: string, inner: string): Draft {
	const cg = /<colgroup>[\s\S]*?<\/colgroup>/i.exec(inner);
	const colgroup = cg ? `<colgroup>\n${[...cg[0].matchAll(/<col\b[^>]*?\/?>/gi)].map((m) => m[0].replace(/\s*\/?>$/, " />")).join("\n")}\n</colgroup>` : "";
	const rows: { attrs: string; cells: { attrs: string; text: string }[] }[] = [];
	for (const tr of inner.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
		const cells: { attrs: string; text: string }[] = [];
		for (const td of tr[2].matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>|<(td|th)\b([^>]*)\/>/gi)) {
			const text = (td[3] ?? "").trim().split(/\n+/).join("<br />");
			cells.push({ attrs: (td[2] ?? td[5] ?? "").replace(/\s+$/, ""), text: normInline(text) });
		}
		rows.push({ attrs: tr[1].replace(/\s+$/, ""), cells });
	}
	return { k: "table", open, colgroup, rows };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export interface PageRec {
	id: string;
	title: string;
	titleProp: string;
	parent: { type: "page_id"; page_id: string } | { type: "workspace" } | { type: "data_source_id"; data_source_id: string; database_id: string };
	created: number;
	edited: number;
	inTrash: boolean;
	blocks: FNode[];
	cover: unknown;
	icon: unknown;
	props: Record<string, unknown>;
}

interface DbRec {
	id: string;
	dsId: string;
	title: string;
	parentPage: string;
	schema: Record<string, { type: string; name: string }>;
	inTrash: boolean;
}

interface Upload {
	id: string;
	filename: string;
	contentType: string;
	status: "pending" | "uploaded";
	data?: Uint8Array;
}

export interface ServerOptions {
	token?: string;
	version?: string;
	/** "md" → ![cap](url); "tag" → <image source="url">cap</image>. */
	imageStyle?: "md" | "tag";
	/** Max results per search page (Notion caps at 100). */
	searchPageSize?: number;
	/** Pages created less than this many ms ago are not yet in search results. */
	searchLagMs?: number;
	/** Every Nth request is answered with 429. */
	rateLimitEvery?: number;
	retryAfter?: string;
	/** GET of a trashed page: "flag" (200 + in_trash) or "404". */
	trashed?: "flag" | "404";
	/** Old strings with signed URLs: "lenient" matches by file identity, "strict" never matches. */
	signedUrlMatching?: "lenient" | "strict";
	maxBodyBytes?: number;
	maxUploadBytes?: number;
	/** Pages with more top-level blocks are returned truncated. */
	truncateBlocks?: number;
}

export interface LoggedRequest {
	method: string;
	path: string;
	body: any;
	status: number;
}

const WS = "eca1948e-0a2b-4c1d-9f3e-5a6b7c8d9e0f";

export class NotionServer {
	pages = new Map<string, PageRec>();
	dbs = new Map<string, DbRec>();
	uploads = new Map<string, Upload>();
	log: LoggedRequest[] = [];
	/** Server clock (starts at the real time so client and server clocks agree). */
	now = Date.now();
	stats = { signedUrlsResent: 0, recreatedFileBlocks: 0 };
	issued = new Map<string, number>();
	failures: ("network" | 500 | 502 | 503 | 429)[] = [];
	onRequest?: (req: HttpRequest) => void;
	private reqCount = 0;
	opts: Required<ServerOptions>;

	constructor(opts: ServerOptions = {}) {
		this.opts = {
			token: "secret_test",
			version: "2026-12-01",
			imageStyle: "md",
			searchPageSize: 100,
			searchLagMs: 0,
			rateLimitEvery: 0,
			retryAfter: "0",
			trashed: "flag",
			signedUrlMatching: "lenient",
			maxBodyBytes: 500 * 1024,
			maxUploadBytes: 5 * 1024 * 1024,
			truncateBlocks: Infinity,
			...opts,
		};
	}

	advance(ms: number): void {
		this.now += ms;
	}

	// ------------------------------------------------------------ helpers used by tests ("the user in Notion")

	private ctx(): ParseCtx {
		return { stats: this.stats };
	}

	private assign(d: Draft[]): FNode[] {
		return d.map((x) => {
			const n = { ...x, id: x.id ?? newId() } as FNode;
			if ("children" in n && n.children) (n as { children: FNode[] }).children = this.assign(n.children as Draft[]);
			return n;
		});
	}

	userCreatePage(parentId: string | null, title: string, md = "", opts: { keepTime?: boolean } = {}): string {
		if (!opts.keepTime) this.advance(120_000);
		return this.createPageRec(parentId ? { type: "page_id", page_id: undash(parentId) } : { type: "workspace" }, title, md);
	}

	private createPageRec(parent: PageRec["parent"], title: string, md: string, titleProp = "title", props: Record<string, unknown> = {}): string {
		const id = newId();
		const blocks = this.assign(parseMd(md, this.ctx()));
		this.checkNewChildren(id, [], blocks, true);
		this.pages.set(id, { id, title, titleProp, parent, created: this.now, edited: this.now, inTrash: false, blocks, cover: null, icon: null, props });
		if (parent.type === "page_id") {
			const p = this.pages.get(parent.page_id)!;
			p.blocks.push({ id, k: "child", kind: "page", ref: id });
			p.edited = this.now;
		}
		return id;
	}

	userEdit(pageId: string, fn: (keyMd: string) => string, opts: { keepTime?: boolean } = {}): void {
		if (!opts.keepTime) this.advance(120_000);
		const p = this.page(pageId);
		const md = fn(this.serialize(p.blocks, "key"));
		p.blocks = this.reconcile(p.blocks, parseMd(md, this.ctx()));
		p.edited = this.now;
	}

	userRename(pageId: string, title: string): void {
		this.advance(120_000);
		const p = this.page(pageId);
		p.title = title;
		p.edited = this.now;
	}

	userTrash(pageId: string): void {
		this.advance(120_000);
		const p = this.page(pageId);
		p.inTrash = true;
		p.edited = this.now;
		for (const q of this.pages.values()) q.blocks = q.blocks.filter((b) => !(b.k === "child" && b.ref === p.id));
	}

	userAddImage(pageId: string, name: string, data = new Uint8Array([137, 80, 78, 71]), caption = ""): string {
		this.advance(120_000);
		const up: Upload = { id: newId(), filename: name, contentType: "image/png", status: "uploaded", data };
		this.uploads.set(up.id, up);
		const p = this.page(pageId);
		p.blocks.push({ id: newId(), k: "media", kind: "image", src: { kind: "upload", uploadId: up.id, name }, caption, style: this.opts.imageStyle });
		p.edited = this.now;
		return up.id;
	}

	createDatabase(parentPageId: string, title: string, schema: Record<string, string> = {}): { dbId: string; dsId: string } {
		const id = newId();
		const dsId = newId();
		const sch: DbRec["schema"] = { Name: { type: "title", name: "Name" } };
		for (const [k, t] of Object.entries(schema)) sch[k] = { type: t, name: k };
		this.dbs.set(id, { id, dsId, title, parentPage: undash(parentPageId), schema: sch, inTrash: false });
		const p = this.page(parentPageId);
		p.blocks.push({ id, k: "child", kind: "database", ref: id });
		return { dbId: id, dsId };
	}

	createRow(dsId: string, title: string, md: string, props: Record<string, unknown> = {}): string {
		this.advance(120_000);
		const db = [...this.dbs.values()].find((d) => d.dsId === undash(dsId))!;
		return this.createPageRec({ type: "data_source_id", data_source_id: db.dsId, database_id: db.id }, title, md, "Name", props);
	}

	page(id: string): PageRec {
		const p = this.pages.get(undash(id));
		if (!p) throw new Error(`no page ${id}`);
		return p;
	}

	/** Current markdown as the API returns it (fresh signed URLs). */
	markdown(id: string): string {
		return this.serialize(this.page(id).blocks, "read");
	}

	/** Markdown with stable file references (for assertions). */
	keyMarkdown(id: string): string {
		return this.serialize(this.page(id).blocks, "key");
	}

	childrenOf(id: string): PageRec[] {
		return [...this.pages.values()].filter((p) => p.parent.type === "page_id" && p.parent.page_id === undash(id) && !p.inTrash);
	}

	findByTitle(title: string): PageRec[] {
		return [...this.pages.values()].filter((p) => p.title === title && !p.inTrash);
	}

	countRequests(method: string, re: RegExp): number {
		return this.log.filter((r) => r.method === method && re.test(r.path)).length;
	}

	// ------------------------------------------------------------ serialisation

	private fileUrl(src: Src, mode: "read" | "key"): string {
		if (src.kind === "external") return src.url;
		if (mode === "key") return `notion-file://${src.uploadId}/${encodeURIComponent(src.name)}`;
		const sig = hex(64);
		this.issued.set(sig, this.now);
		const date = new Date(this.now).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
		return `https://prod-files-secure.s3.us-west-2.amazonaws.com/${WS}/${dash(src.uploadId)}/${encodeURIComponent(src.name)}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=ASIAZI2LB466%2F20261201%2Fus-west-2%2Fs3%2Faws4_request&X-Amz-Date=${date}&X-Amz-Expires=3600&X-Amz-Signature=${sig}&X-Amz-SignedHeaders=host&x-id=GetObject`;
	}

	serialize(nodes: FNode[], mode: "read" | "key"): string {
		let out = "";
		nodes.forEach((n, i) => {
			if (i > 0) {
				const prev = nodes[i - 1];
				const fam = (x: FNode) => (x.k === "li" ? (x.kind === "num" ? "num" : "bullet") : null);
				out += fam(prev) && fam(prev) === fam(n) ? "\n" : "\n\n";
			}
			out += this.ser(n, mode, nodes, i);
		});
		return out;
	}

	private ser(n: FNode, mode: "read" | "key", siblings: FNode[], idx: number): string {
		switch (n.k) {
			case "para":
				return n.text || "<empty-block/>";
			case "heading":
				return `${"#".repeat(n.level)} ${n.text}`;
			case "li": {
				let marker = "-";
				if (n.kind === "num") {
					let s = idx, num = 0;
					while (s > 0 && siblings[s - 1].k === "li" && (siblings[s - 1] as { kind: string }).kind === "num") s--;
					const first = siblings[s] as { start?: number };
					num = (first.start ?? 1) + (idx - s);
					marker = `${num}.`;
				}
				const task = n.kind === "todo" ? `[${n.checked ? "x" : " "}] ` : "";
				const pad = " ".repeat(marker.length + 1);
				const head = `${marker} ${task}${n.text}`.trimEnd();
				if (!n.children.length) return head;
				const kids = this.serialize(n.children, mode).split("\n").map((l) => (l ? pad + l : l)).join("\n");
				return `${head}\n${kids}`;
			}
			case "quote": {
				const head = `> ${n.text}`;
				if (!n.children.length) return head;
				return `<quote>\n${n.text}\n\n${this.serialize(n.children, mode)}\n</quote>`;
			}
			case "tag": {
				const close = `</${n.name}>`;
				if (n.name === "columns") return `${n.open}\n${n.children.map((c) => this.ser(c, mode, n.children, 0)).join("\n")}\n${close}`;
				if (n.name === "column" || n.name === "synced-block") return `${n.open}\n${this.serialize(n.children, mode)}\n${close}`;
				const kids = n.children.length ? `\n\n${this.serialize(n.children, mode)}` : "";
				return `${n.open}\n${n.title}${kids}\n${close}`;
			}
			case "table": {
				const out = [n.open];
				if (n.colgroup) out.push(n.colgroup);
				for (const r of n.rows) {
					out.push(`<tr${r.attrs}>`);
					for (const c of r.cells) out.push(`<td${c.attrs}>`, c.text, "</td>");
					out.push("</tr>");
				}
				out.push("</table>");
				return out.join("\n");
			}
			case "code":
			case "eq":
				return n.raw;
			case "hr":
				return "---";
			case "media": {
				const url = this.fileUrl(n.src, mode);
				if (n.kind === "image" && this.opts.imageStyle === "md") return `![${n.caption}](${url})`;
				return n.caption ? `<${n.kind} source="${url}">${n.caption}</${n.kind}>` : `<${n.kind} source="${url}" />`;
			}
			case "child": {
				if (n.kind === "database") {
					const db = this.dbs.get(n.ref);
					return `<database url="https://www.notion.so/${n.ref}">${db?.title ?? ""}</database>`;
				}
				const p = this.pages.get(n.ref);
				return `<page url="https://www.notion.so/${n.ref}">${p?.title ?? ""}</page>`;
			}
			case "raw":
				return n.raw;
		}
	}

	private key(n: FNode): string {
		return this.ser(n, "key", [n], 0) + (n.k === "li" ? `#${n.kind}` : "");
	}

	/** Keep the identity (ids, file uploads) of blocks that did not change. */
	private reconcile(old: FNode[], drafts: Draft[]): FNode[] {
		const ok = old.map((n) => this.key(n));
		const fresh = this.assign(drafts);
		const nk = fresh.map((n) => this.key(n));
		const pairs = lcs(nk, ok);
		const out = fresh.slice();
		for (const [a, b] of pairs) out[a] = old[b];
		for (let i = 0; i < out.length; i++) {
			if (out[i] === fresh[i] && fresh[i].k === "media" && (fresh[i] as { src: Src }).src.kind === "upload") this.stats.recreatedFileBlocks++;
		}
		return out;
	}

	private checkNewChildren(pageId: string, before: FNode[], after: FNode[], creating: boolean): string | null {
		const refs = (ns: FNode[]) => {
			const s: string[] = [];
			const walk = (xs: FNode[]) => xs.forEach((x) => {
				if (x.k === "child") s.push(x.ref);
				if ("children" in x && x.children) walk(x.children);
			});
			walk(ns);
			return s;
		};
		const prev = new Set(refs(before));
		for (const r of refs(after)) {
			if (!prev.has(r)) {
				const child = this.pages.get(r);
				const isChild = child && child.parent.type === "page_id" && child.parent.page_id === pageId;
				const db = this.dbs.get(r);
				if (!(isChild || (db && db.parentPage === pageId)) || creating) return `Cannot create or move page/database ${r} with markdown.`;
			}
		}
		return null;
	}

	private missingChildren(before: FNode[], after: FNode[]): string[] {
		const refs = (ns: FNode[]) => {
			const s: string[] = [];
			const walk = (xs: FNode[]) => xs.forEach((x) => {
				if (x.k === "child") s.push(x.ref);
				if ("children" in x && x.children) walk(x.children);
			});
			walk(ns);
			return s;
		};
		const now = new Set(refs(after));
		return refs(before).filter((r) => !now.has(r));
	}

	// ------------------------------------------------------------ block JSON

	private rich(text: string): unknown[] {
		const plain = plainOf(text);
		return plain ? [{ type: "text", text: { content: plain, link: null }, plain_text: plain, annotations: {}, href: null }] : [];
	}

	private blockJson(n: FNode, parent: { type: string; [k: string]: unknown }): Record<string, unknown> {
		const base = { object: "block", id: dash(n.id), parent, created_time: iso(this.now), last_edited_time: iso(this.now), has_children: false, in_trash: false, archived: false };
		const kids = "children" in n && (n as { children?: FNode[] }).children?.length ? true : false;
		switch (n.k) {
			case "para":
				return { ...base, type: "paragraph", paragraph: { rich_text: this.rich(n.text), color: "default" } };
			case "heading":
				return { ...base, type: `heading_${n.level}`, [`heading_${n.level}`]: { rich_text: this.rich(n.text), color: "default", is_toggleable: false } };
			case "li": {
				const t = n.kind === "num" ? "numbered_list_item" : n.kind === "todo" ? "to_do" : "bulleted_list_item";
				return { ...base, has_children: kids, type: t, [t]: { rich_text: this.rich(n.text), color: "default", ...(n.kind === "todo" ? { checked: !!n.checked } : {}) } };
			}
			case "quote":
				return { ...base, has_children: kids, type: "quote", quote: { rich_text: this.rich(n.text), color: "default" } };
			case "tag": {
				const map: Record<string, string> = { callout: "callout", toggle: "toggle", quote: "quote", columns: "column_list", column: "column", p: "paragraph", h1: "heading_1", h2: "heading_2", h3: "heading_3", h4: "heading_4", details: "toggle", "synced-block": "synced_block" };
				const t = map[n.name] ?? "unsupported";
				return { ...base, has_children: kids, type: t, [t]: { rich_text: n.title === "<p />" ? [] : this.rich(n.title) } };
			}
			case "table":
				return { ...base, has_children: true, type: "table", table: { table_width: n.rows[0]?.cells.length ?? 0, has_column_header: true, has_row_header: false } };
			case "code":
				return { ...base, type: "code", code: { rich_text: this.rich(n.raw.split("\n").slice(1, -1).join("\n")), language: "plain text" } };
			case "eq":
				return { ...base, type: "equation", equation: { expression: n.raw.replace(/^\$\$\n?|\n?\$\$$/g, "") } };
			case "hr":
				return { ...base, type: "divider", divider: {} };
			case "media": {
				const file = n.src.kind === "upload" ? { type: "file", file: { url: this.fileUrl(n.src, "read"), expiry_time: iso(this.now + 3600_000, false) } } : { type: "external", external: { url: n.src.url } };
				return { ...base, type: n.kind, [n.kind]: { caption: this.rich(n.caption), ...file } };
			}
			case "child":
				if (n.kind === "database") return { ...base, id: dash(n.ref), type: "child_database", child_database: { title: this.dbs.get(n.ref)?.title ?? "" } };
				return { ...base, id: dash(n.ref), type: "child_page", child_page: { title: this.pages.get(n.ref)?.title ?? "" } };
			case "raw":
				if (n.raw === "<empty-block/>" || n.raw === "<p />") return { ...base, type: "paragraph", paragraph: { rich_text: [], color: "default" } };
				return { ...base, type: "unsupported", unsupported: {} };
		}
	}

	/** Find a block (or page) and the list that contains it. */
	private locate(id: string): { page: PageRec; list: FNode[]; node: FNode | null } | null {
		const u = undash(id);
		const pg = this.pages.get(u);
		if (pg) return { page: pg, list: pg.blocks, node: null };
		for (const p of this.pages.values()) {
			const walk = (list: FNode[]): { list: FNode[]; node: FNode } | null => {
				for (const n of list) {
					if (n.id === u) return { list, node: n };
					if ("children" in n && n.children) {
						const r = walk(n.children as FNode[]);
						if (r) return r;
					}
				}
				return null;
			};
			const r = walk(p.blocks);
			if (r) return { page: p, ...r };
		}
		return null;
	}

	// ------------------------------------------------------------ JSON objects

	pageJson(p: PageRec): Record<string, unknown> {
		const titleRt = [{ type: "text", text: { content: p.title, link: null }, plain_text: p.title, annotations: {}, href: null }];
		const props: Record<string, unknown> = { [p.titleProp]: { id: "title", type: "title", title: titleRt } };
		if (p.parent.type === "data_source_id") {
			const db = this.dbs.get(p.parent.database_id)!;
			for (const [name, def] of Object.entries(db.schema)) {
				if (def.type === "title") continue;
				props[name] = { id: hex(4), type: def.type, [def.type]: p.props[name] ?? (def.type === "multi_select" ? [] : def.type === "rich_text" ? [] : null) };
			}
		}
		const parent = p.parent.type === "page_id" ? { type: "page_id", page_id: dash(p.parent.page_id) }
			: p.parent.type === "workspace" ? { type: "workspace", workspace: true }
			: { type: "data_source_id", data_source_id: dash(p.parent.data_source_id), database_id: dash(p.parent.database_id) };
		const slug = p.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
		return {
			object: "page",
			id: dash(p.id),
			created_time: iso(p.created),
			last_edited_time: iso(p.edited),
			created_by: { object: "user", id: "u1" },
			last_edited_by: { object: "user", id: "u1" },
			cover: p.cover,
			icon: p.icon,
			parent,
			archived: p.inTrash,
			in_trash: p.inTrash,
			is_locked: false,
			properties: props,
			url: `https://www.notion.so/${slug ? slug + "-" : ""}${p.id}`,
			public_url: null,
		};
	}

	// ------------------------------------------------------------ HTTP

	http: HttpFn = async (req) => {
		this.onRequest?.(req);
		const fail = this.failures.shift();
		if (fail === "network") throw new Error("net::ERR_CONNECTION_RESET");
		this.reqCount++;
		let res: HttpResponse;
		if (fail) res = this.err(fail, fail === 429 ? "rate_limited" : "internal_server_error", "Injected failure", fail === 429 ? { "retry-after": this.opts.retryAfter } : {});
		else if (this.opts.rateLimitEvery && this.reqCount % this.opts.rateLimitEvery === 0) res = this.err(429, "rate_limited", "You have been rate limited. Please try again in a few minutes.", { "retry-after": this.opts.retryAfter });
		else {
			try {
				res = this.route(req);
			} catch (e) {
				res = this.err(500, "internal_server_error", `fake crashed: ${(e as Error).stack}`);
			}
		}
		let body: unknown = req.body;
		if (typeof req.body === "string") {
			try {
				body = JSON.parse(req.body);
			} catch {
				/* keep */
			}
		}
		this.log.push({ method: req.method, path: req.url.replace(/^https:\/\/api\.notion\.com\/v1/, ""), body, status: res.status });
		return res;
	};

	private respond(status: number, json: unknown, headers: Record<string, string> = {}): HttpResponse {
		const text = JSON.stringify(json);
		return { status, headers: { "content-type": "application/json", ...headers }, text, json, arrayBuffer: new TextEncoder().encode(text).buffer as ArrayBuffer };
	}

	private err(status: number, code: string, message: string, headers: Record<string, string> = {}): HttpResponse {
		return this.respond(status, { object: "error", status, code, message, request_id: hex(8) }, headers);
	}

	private bad(message: string): HttpResponse {
		return this.err(400, "validation_error", message);
	}

	private notFound(id: string): HttpResponse {
		return this.err(404, "object_not_found", `Could not find page with ID: ${dash(id)}. Make sure the relevant pages and databases are shared with your integration.`);
	}

	private livePage(id: string): PageRec | null {
		const p = this.pages.get(undash(id));
		return p && !p.inTrash ? p : null;
	}

	private route(req: HttpRequest): HttpResponse {
		// Downloads of signed file URLs.
		if (req.url.startsWith("https://prod-files-secure.")) return this.download(req.url);
		if (!req.url.startsWith("https://api.notion.com/v1/")) return this.err(404, "not_found", `Unknown host ${req.url}`);
		const h = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
		if (h.authorization !== `Bearer ${this.opts.token}`) return this.err(401, "unauthorized", "API token is invalid.");
		if (h["notion-version"] !== this.opts.version) return this.err(400, "missing_version", "Notion-Version header failed validation.");
		const url = new URL(req.url);
		const path = url.pathname.replace(/^\/v1/, "");
		const m = req.method.toUpperCase();
		// File upload content (multipart).
		let mm = /^\/file_uploads\/([0-9a-f-]+)\/send$/.exec(path);
		if (mm && m === "POST") return this.uploadSend(mm[1], req, h);
		let body: any = undefined;
		if (req.body !== undefined) {
			if (typeof req.body !== "string") return this.bad("Body must be JSON.");
			if (new TextEncoder().encode(req.body).length > this.opts.maxBodyBytes) return this.err(413, "payload_too_large", "Request body too large.");
			if (!/application\/json/.test(h["content-type"] ?? "")) return this.bad("Content-Type must be application/json.");
			try {
				body = JSON.parse(req.body);
			} catch {
				return this.err(400, "invalid_json", "Body is not valid JSON.");
			}
		}
		if (path === "/users/me" && m === "GET") return this.respond(200, { object: "user", id: dash(newId()), type: "bot", name: "Notion Bridge", bot: { workspace_name: "Workspace-1" } });
		if (path === "/search" && m === "POST") return this.search(body ?? {});
		if (path === "/pages" && m === "POST") return this.createPage(body);
		if (path === "/file_uploads" && m === "POST") return this.createUpload(body);
		mm = /^\/pages\/([0-9a-f-]+)\/markdown$/.exec(path);
		if (mm && m === "GET") {
			if (url.searchParams.get("markdown_version") !== "v2") return this.bad("markdown_version=v2 is required for this test server.");
			const p = this.livePage(mm[1]);
			if (!p) return this.notFound(mm[1]);
			let blocks = p.blocks;
			let truncated = false;
			if (blocks.length > this.opts.truncateBlocks) {
				blocks = blocks.slice(0, this.opts.truncateBlocks);
				truncated = true;
			}
			return this.respond(200, { object: "page_markdown", id: dash(p.id), markdown: this.serialize(blocks, "read"), truncated, unknown_block_ids: [] });
		}
		if (mm && m === "PATCH") return this.patchMarkdown(mm[1], body);
		mm = /^\/pages\/([0-9a-f-]+)$/.exec(path);
		if (mm && m === "GET") {
			const p = this.pages.get(undash(mm[1]));
			if (!p || (p.inTrash && this.opts.trashed === "404")) return this.notFound(mm[1]);
			return this.respond(200, this.pageJson(p));
		}
		if (mm && m === "PATCH") return this.patchPage(mm[1], body);
		mm = /^\/blocks\/([0-9a-f-]+)\/children$/.exec(path);
		if (mm && m === "GET") return this.listChildren(mm[1], url);
		if (mm && m === "PATCH") return this.appendChildren(mm[1], body);
		mm = /^\/blocks\/([0-9a-f-]+)$/.exec(path);
		if (mm && m === "DELETE") return this.deleteBlock(mm[1]);
		if (mm && m === "PATCH") return this.patchBlock(mm[1], body);
		mm = /^\/data_sources\/([0-9a-f-]+)$/.exec(path);
		if (mm && m === "GET") {
			const db = [...this.dbs.values()].find((d) => d.dsId === undash(mm![1]));
			if (!db) return this.err(404, "object_not_found", "Could not find data source.");
			return this.respond(200, {
				object: "data_source", id: dash(db.dsId), title: [{ plain_text: db.title }],
				parent: { type: "database_id", database_id: dash(db.id) }, database_parent: { type: "page_id", page_id: dash(db.parentPage) },
				properties: Object.fromEntries(Object.entries(db.schema).map(([k, v]) => [k, { id: hex(4), name: v.name, type: v.type }])),
			});
		}
		mm = /^\/data_sources\/([0-9a-f-]+)\/query$/.exec(path);
		if (mm && m === "POST") {
			const db = [...this.dbs.values()].find((d) => d.dsId === undash(mm![1]));
			if (!db) return this.err(404, "object_not_found", "Could not find data source.");
			const rows = [...this.pages.values()].filter((p) => p.parent.type === "data_source_id" && p.parent.data_source_id === db.dsId && !p.inTrash);
			return this.paginate(rows.map((p) => this.pageJson(p)), body ?? {}, 100);
		}
		mm = /^\/databases\/([0-9a-f-]+)$/.exec(path);
		if (mm && m === "GET") {
			const db = this.dbs.get(undash(mm[1]));
			if (!db) return this.err(404, "object_not_found", "Could not find database.");
			return this.respond(200, { object: "database", id: dash(db.id), title: [{ plain_text: db.title }], parent: { type: "page_id", page_id: dash(db.parentPage) }, data_sources: [{ id: dash(db.dsId), name: db.title }], in_trash: db.inTrash });
		}
		return this.err(400, "invalid_request_url", `Invalid request URL: ${m} ${path}`);
	}

	private paginate(all: unknown[], body: { start_cursor?: string; page_size?: number }, max: number): HttpResponse {
		const size = body.page_size ?? 100;
		if (typeof size !== "number" || size < 1 || size > 100) return this.bad("page_size should be ≤ 100.");
		const n = Math.min(size, max);
		const start = body.start_cursor ? parseInt(Buffer.from(body.start_cursor, "base64").toString(), 10) : 0;
		if (body.start_cursor && isNaN(start)) return this.bad("start_cursor is invalid.");
		const results = all.slice(start, start + n);
		const more = start + n < all.length;
		return this.respond(200, { object: "list", results, has_more: more, next_cursor: more ? Buffer.from(String(start + n)).toString("base64") : null, type: "page_or_data_source" });
	}

	private search(body: any): HttpResponse {
		if (body.filter && !(body.filter.property === "object" && ["page", "data_source"].includes(body.filter.value))) return this.bad("filter.value should be page or data_source.");
		const q = String(body.query ?? "").toLowerCase();
		const visible = (created: number) => this.now - created >= this.opts.searchLagMs;
		let items: { edited: number; json: unknown }[] = [];
		if (!body.filter || body.filter.value === "page") {
			for (const p of this.pages.values()) {
				if (p.inTrash || !visible(p.created)) continue;
				if (q && !p.title.toLowerCase().includes(q)) continue;
				items.push({ edited: p.edited, json: this.pageJson(p) });
			}
		}
		if (!body.filter || body.filter.value === "data_source") {
			for (const d of this.dbs.values()) if (!q || d.title.toLowerCase().includes(q)) items.push({ edited: 0, json: { object: "data_source", id: dash(d.dsId), title: [{ plain_text: d.title }] } });
		}
		items = items.sort((a, b) => b.edited - a.edited);
		return this.paginate(items.map((x) => x.json), body, this.opts.searchPageSize);
	}

	private titleFromProps(props: any, titleProp: string): string | HttpResponse {
		const t = props?.[titleProp];
		if (!t || !Array.isArray(t.title)) return this.bad(`body.properties.${titleProp}.title should be an array.`);
		let s = "";
		for (const r of t.title) {
			if (r?.type !== "text" || typeof r.text?.content !== "string") return this.bad("Title rich text must be {type:'text', text:{content}}.");
			if (r.text.content.length > 2000) return this.bad("Title rich text content length should be ≤ 2000.");
			s += r.text.content;
		}
		return s;
	}

	private createPage(body: any): HttpResponse {
		if (!body || typeof body !== "object") return this.bad("Body is required.");
		if ("markdown_version" in body && !("markdown" in body)) return this.bad("The `markdown_version` parameter can only be used with `markdown`.");
		if ("markdown" in body && typeof body.markdown !== "string") return this.bad("body.markdown should be a string.");
		if ("markdown" in body && body.markdown_version !== undefined && body.markdown_version !== "v2") return this.bad("markdown_version should be v2.");
		if ("markdown" in body && "children" in body) return this.bad("Provide either markdown or children, not both.");
		const parent = body.parent;
		if (!parent || typeof parent !== "object") return this.bad("body.parent should be defined.");
		let rec: PageRec["parent"];
		let titleProp = "title";
		if (parent.page_id) {
			if (parent.type && parent.type !== "page_id") return this.bad("parent.type mismatch.");
			const pp = this.livePage(parent.page_id);
			if (!pp) return this.notFound(parent.page_id);
			rec = { type: "page_id", page_id: pp.id };
		} else if (parent.data_source_id) {
			const db = [...this.dbs.values()].find((d) => d.dsId === undash(parent.data_source_id));
			if (!db) return this.err(404, "object_not_found", "Could not find data source.");
			rec = { type: "data_source_id", data_source_id: db.dsId, database_id: db.id };
			titleProp = "Name";
		} else if (parent.workspace) {
			return this.bad("Internal integrations cannot create workspace-level pages; provide a parent page.");
		} else return this.bad("body.parent.page_id or data_source_id should be defined.");
		const title = this.titleFromProps(body.properties, titleProp);
		if (typeof title !== "string") return title;
		const extraProps = Object.keys(body.properties ?? {}).filter((k) => k !== titleProp);
		if (extraProps.length && rec.type === "page_id") return this.bad(`Invalid property for a page: ${extraProps[0]}.`);
		const md = body.markdown ?? "";
		const drafts = parseMd(md, this.ctx());
		const blocks = this.assign(drafts);
		const problem = this.checkNewChildren("", [], blocks, true);
		if (problem) return this.bad(problem);
		this.now += 1000;
		const id = this.createPageRec(rec, title, "", titleProp);
		this.page(id).blocks = blocks;
		if (body.cover) this.page(id).cover = body.cover;
		if (body.icon) this.page(id).icon = body.icon;
		return this.respond(200, this.pageJson(this.page(id)));
	}

	private patchPage(id: string, body: any): HttpResponse {
		const p = this.pages.get(undash(id));
		if (!p) return this.notFound(id);
		if (!body || typeof body !== "object") return this.bad("Body is required.");
		const allowed = new Set(["properties", "cover", "icon", "in_trash", "archived", "is_locked"]);
		for (const k of Object.keys(body)) if (!allowed.has(k)) return this.bad(`body.${k} is not a valid page property.`);
		if (p.inTrash && !(body.in_trash === false || body.archived === false)) return this.bad("Can't edit block that is archived. You must unarchive the block before editing.");
		if (body.properties) {
			for (const [name, val] of Object.entries<any>(body.properties)) {
				if (name === p.titleProp) {
					const t = this.titleFromProps(body.properties, name);
					if (typeof t !== "string") return t;
					p.title = t;
					continue;
				}
				if (p.parent.type !== "data_source_id") return this.bad(`${name} is not a property that exists.`);
				const db = this.dbs.get(p.parent.database_id)!;
				const def = db.schema[name];
				if (!def) return this.bad(`${name} is not a property that exists.`);
				if (!(def.type in val)) return this.bad(`${name} is expected to be ${def.type}.`);
				p.props[name] = val[def.type];
			}
		}
		if (body.cover !== undefined) {
			if (body.cover && !(body.cover.type === "external" && typeof body.cover.external?.url === "string")) return this.bad("Invalid cover.");
			p.cover = body.cover;
		}
		if (body.in_trash !== undefined || body.archived !== undefined) {
			p.inTrash = !!(body.in_trash ?? body.archived);
			if (p.inTrash) for (const q of this.pages.values()) q.blocks = q.blocks.filter((b) => !(b.k === "child" && b.ref === p.id));
		}
		this.now += 1000;
		p.edited = this.now;
		return this.respond(200, this.pageJson(p));
	}

	private toKeySpace(s: string): string {
		return s.replace(/https:\/\/prod-files-secure\.s3\.us-west-2\.amazonaws\.com\/[^\s)"]+/g, (u) => {
			const m = RE_SIGNED.exec(u);
			if (!m) return u;
			this.stats.signedUrlsResent++;
			if (this.opts.signedUrlMatching === "strict") return `${u}#unmatchable`;
			return `notion-file://${undash(m[1])}/${m[2]}`;
		});
	}

	private patchMarkdown(id: string, body: any): HttpResponse {
		const p = this.pages.get(undash(id));
		if (!p) return this.notFound(id);
		if (p.inTrash) return this.bad("Can't edit block that is archived. You must unarchive the block before editing.");
		if (!body || typeof body !== "object") return this.bad("Body is required.");
		if (body.markdown_version !== undefined && body.markdown_version !== "v2") return this.bad("markdown_version should be v2.");
		const before = p.blocks;
		const cur = this.serialize(before, "key");
		let next: string;
		let allowDelete = false;
		if (body.type === "update_content") {
			const u = body.update_content;
			if (!u || !Array.isArray(u.content_updates) || !u.content_updates.length) return this.bad("body.update_content.content_updates should be a non-empty array.");
			if (u.content_updates.length > 100) return this.bad("Too many content updates (max 100).");
			allowDelete = !!u.allow_deleting_content;
			next = cur;
			for (const [i, c] of u.content_updates.entries()) {
				if (typeof c?.old_str !== "string" || typeof c?.new_str !== "string") return this.bad(`content_updates[${i}] needs old_str and new_str strings.`);
				if (!c.old_str) return this.bad(`content_updates[${i}].old_str should not be empty.`);
				const o = this.toKeySpace(c.old_str);
				const nw = this.toKeySpace(c.new_str);
				let count = 0;
				for (let at = next.indexOf(o); at >= 0; at = next.indexOf(o, at + 1)) count++;
				if (count === 0) return this.bad(`content_updates[${i}]: old_str was not found in the page content.`);
				if (count > 1 && !c.replace_all_matches) return this.bad(`content_updates[${i}]: old_str matches ${count} locations; make it unique or set replace_all_matches.`);
				next = c.replace_all_matches ? next.split(o).join(nw) : next.replace(o, () => nw);
			}
		} else if (body.type === "replace_content") {
			const r = body.replace_content;
			if (!r || typeof r.new_str !== "string") return this.bad("body.replace_content.new_str should be a string.");
			allowDelete = !!r.allow_deleting_content;
			next = this.toKeySpace(r.new_str);
		} else return this.bad("body.type should be update_content or replace_content.");
		const after = this.reconcile(before, parseMd(next, this.ctx()));
		const problem = this.checkNewChildren(p.id, before, after, false);
		if (problem) return this.bad(problem);
		const missing = this.missingChildren(before, after);
		if (missing.length && !allowDelete) return this.bad(`This update would delete ${missing.length} child page(s) or database(s). Set allow_deleting_content to true to allow this.`);
		for (const r of missing) {
			const c = this.pages.get(r);
			if (c) c.inTrash = true;
		}
		p.blocks = after;
		this.now += 1000;
		p.edited = this.now;
		return this.respond(200, { object: "page_markdown", id: dash(p.id), markdown: this.serialize(p.blocks, "read"), truncated: false, unknown_block_ids: [] });
	}

	private listChildren(id: string, url: URL): HttpResponse {
		const loc = this.locate(id);
		if (!loc || loc.page.inTrash) return this.notFound(id);
		let list: FNode[];
		let parent: { type: string; [k: string]: unknown };
		if (!loc.node) {
			list = loc.page.blocks;
			parent = { type: "page_id", page_id: dash(loc.page.id) };
		} else {
			list = "children" in loc.node && loc.node.children ? (loc.node.children as FNode[]) : [];
			parent = { type: "block_id", block_id: dash(loc.node.id) };
		}
		const size = parseInt(url.searchParams.get("page_size") ?? "100", 10);
		const cursor = url.searchParams.get("start_cursor");
		return this.paginate(list.map((n) => this.blockJson(n, parent)), { page_size: size, start_cursor: cursor ?? undefined }, 100);
	}

	private nodeFromJson(b: any): Draft | string {
		if (!b || typeof b !== "object" || typeof b.type !== "string" || !(b.type in b)) return "Each child must have a type and a matching object.";
		const v = b[b.type];
		const caption = (v.caption ?? []).map((r: any) => r.text?.content ?? "").join("");
		if (["image", "file", "pdf", "video", "audio"].includes(b.type)) {
			if (v.type === "file_upload") {
				const up = this.uploads.get(undash(v.file_upload?.id ?? ""));
				if (!up) return `File upload ${v.file_upload?.id} not found.`;
				if (up.status !== "uploaded") return `File upload ${up.id} is not uploaded yet (status ${up.status}).`;
				return { k: "media", kind: b.type, src: { kind: "upload", uploadId: up.id, name: up.filename }, caption: normInline(caption), style: this.opts.imageStyle };
			}
			if (v.type === "external" && typeof v.external?.url === "string") return { k: "media", kind: b.type, src: { kind: "external", url: v.external.url }, caption: normInline(caption), style: "md" };
			return `${b.type} needs file_upload or external.`;
		}
		if (b.type === "paragraph") return { k: "para", text: normInline((v.rich_text ?? []).map((r: any) => r.text?.content ?? "").join("")) };
		return `Unsupported block type in fake: ${b.type}`;
	}

	private appendChildren(id: string, body: any): HttpResponse {
		const loc = this.locate(id);
		if (!loc || loc.page.inTrash) return this.notFound(id);
		if (!body || !Array.isArray(body.children) || !body.children.length) return this.bad("body.children should be a non-empty array.");
		if (body.children.length > 100) return this.bad("body.children length should be ≤ 100.");
		if ("after" in body) return this.bad("`after` is deprecated; use position.");
		const list: FNode[] = loc.node ? ("children" in loc.node ? (loc.node.children as FNode[]) : []) : loc.page.blocks;
		if (loc.node && !("children" in loc.node)) return this.bad("Block does not support children.");
		let at = list.length;
		if (body.position) {
			const pos = body.position;
			if (pos.type === "after_block") {
				const after = undash(pos.after_block?.id ?? "");
				const k = list.findIndex((n) => n.id === after || (n.k === "child" && n.ref === after));
				if (k < 0) return this.bad(`after_block ${pos.after_block?.id} is not a child of ${dash(id)}.`);
				at = k + 1;
			} else if (pos.type === "start") at = 0;
			else if (pos.type !== "end") return this.bad("position.type should be after_block, start or end.");
		}
		const nodes: FNode[] = [];
		for (const c of body.children) {
			const d = this.nodeFromJson(c);
			if (typeof d === "string") return this.bad(d);
			nodes.push(...this.assign([d]));
		}
		list.splice(at, 0, ...nodes);
		this.now += 1000;
		loc.page.edited = this.now;
		const parent = loc.node ? { type: "block_id", block_id: dash(loc.node.id) } : { type: "page_id", page_id: dash(loc.page.id) };
		return this.respond(200, { object: "list", results: nodes.map((n) => this.blockJson(n, parent)), has_more: false, next_cursor: null });
	}

	private deleteBlock(id: string): HttpResponse {
		const loc = this.locate(id);
		if (!loc || !loc.node) {
			if (loc && !loc.node) return this.bad("Use PATCH /pages/:id with in_trash to delete pages in this fake.");
			return this.err(404, "object_not_found", `Could not find block with ID: ${dash(id)}.`);
		}
		const k = loc.list.indexOf(loc.node);
		loc.list.splice(k, 1);
		if (loc.node.k === "child") {
			const c = this.pages.get(loc.node.ref);
			if (c) c.inTrash = true;
		}
		this.now += 1000;
		loc.page.edited = this.now;
		return this.respond(200, { ...this.blockJson(loc.node, { type: "page_id", page_id: dash(loc.page.id) }), in_trash: true, archived: true });
	}

	private patchBlock(id: string, body: any): HttpResponse {
		const loc = this.locate(id);
		if (!loc || !loc.node) return this.err(404, "object_not_found", `Could not find block with ID: ${dash(id)}.`);
		if (!body?.paragraph) return this.bad("Only paragraph updates are supported by the fake.");
		if (loc.node.k !== "para") return this.bad(`Block type ${loc.node.k} does not match paragraph.`);
		(loc.node as { text: string }).text = normInline((body.paragraph.rich_text ?? []).map((r: any) => r.text?.content ?? "").join(""));
		this.now += 1000;
		loc.page.edited = this.now;
		return this.respond(200, this.blockJson(loc.node, { type: "page_id", page_id: dash(loc.page.id) }));
	}

	private createUpload(body: any): HttpResponse {
		if (!body || body.mode !== "single_part") return this.bad("mode should be single_part.");
		if (typeof body.filename !== "string" || !body.filename) return this.bad("filename is required.");
		if (body.filename.length > 900) return this.bad("filename too long.");
		const up: Upload = { id: newId(), filename: body.filename, contentType: body.content_type ?? "application/octet-stream", status: "pending" };
		this.uploads.set(up.id, up);
		return this.respond(200, { object: "file_upload", id: dash(up.id), status: "pending", filename: up.filename, content_type: up.contentType, upload_url: `https://api.notion.com/v1/file_uploads/${dash(up.id)}/send` });
	}

	private uploadSend(id: string, req: HttpRequest, h: Record<string, string>): HttpResponse {
		const up = this.uploads.get(undash(id));
		if (!up) return this.err(404, "object_not_found", "File upload not found.");
		if (up.status !== "pending") return this.bad("File upload already completed.");
		const ct = h["content-type"] ?? "";
		const b = /boundary=(.+)$/.exec(ct);
		if (!/^multipart\/form-data/.test(ct) || !b) return this.bad("Content-Type must be multipart/form-data with a boundary.");
		if (!(req.body instanceof ArrayBuffer)) return this.bad("Body must be binary multipart data.");
		const bytes = new Uint8Array(req.body);
		const text = new TextDecoder("latin1").decode(bytes);
		const startMarker = `--${b[1]}\r\n`;
		if (!text.startsWith(startMarker)) return this.bad("Multipart body does not start with the boundary.");
		const headEnd = text.indexOf("\r\n\r\n");
		const head = text.slice(startMarker.length, headEnd);
		if (!/name="file"/.test(head)) return this.bad("Multipart part must be named file.");
		const tail = `\r\n--${b[1]}--\r\n`;
		if (!text.endsWith(tail)) return this.bad("Multipart body is not terminated.");
		const data = bytes.slice(headEnd + 4, bytes.length - tail.length);
		if (data.length > this.opts.maxUploadBytes) return this.bad(`File is larger than ${this.opts.maxUploadBytes} bytes (free plan limit).`);
		const pct = /Content-Type:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim();
		if (pct && pct !== up.contentType) return this.bad(`Content type ${pct} does not match ${up.contentType}.`);
		up.data = data;
		up.status = "uploaded";
		return this.respond(200, { object: "file_upload", id: dash(up.id), status: "uploaded", filename: up.filename, content_type: up.contentType });
	}

	private download(url: string): HttpResponse {
		const m = RE_SIGNED.exec(url);
		const sig = /X-Amz-Signature=([0-9a-f]+)/.exec(url)?.[1];
		const at = sig ? this.issued.get(sig) : undefined;
		const xml = (s: number, msg: string) => ({ status: s, headers: { "content-type": "application/xml" }, text: msg, json: null, arrayBuffer: new TextEncoder().encode(msg).buffer as ArrayBuffer });
		if (!m || at === undefined) return xml(403, "<Error><Code>AccessDenied</Code></Error>");
		if (this.now - at > 3600_000) return xml(403, "<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>");
		const up = this.uploads.get(undash(m[1]));
		if (!up?.data) return xml(404, "<Error><Code>NoSuchKey</Code></Error>");
		return { status: 200, headers: { "content-type": up.contentType }, text: "", json: null, arrayBuffer: up.data.slice().buffer as ArrayBuffer };
	}
}

function lcs(a: string[], b: string[]): [number, number][] {
	const n = a.length, m = b.length;
	const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
	for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
	const out: [number, number][] = [];
	let i = 0, j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			out.push([i, j]);
			i++;
			j++;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
		else j++;
	}
	return out;
}
