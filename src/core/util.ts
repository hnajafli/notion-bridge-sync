// Small, dependency-free helpers shared by the converter and the sync engine.

/** cyrb53 — fast 53-bit string hash, returned as hex. Works on desktop and mobile. */
export function hash(str: string, seed = 0): string {
	let h1 = 0xdeadbeef ^ seed;
	let h2 = 0x41c6ce57 ^ seed;
	for (let i = 0; i < str.length; i++) {
		const ch = str.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

export function normalizeNewlines(s: string): string {
	return s.replace(/\r\n?/g, "\n");
}

export function isBlank(line: string | undefined): boolean {
	return line === undefined || /^[ \t]*$/.test(line);
}

/** Visual width of leading whitespace (tabs count to the next multiple of 4). */
export function indentWidth(line: string): number {
	let col = 0;
	for (const ch of line) {
		if (ch === " ") col++;
		else if (ch === "\t") col += 4 - (col % 4);
		else break;
	}
	return col;
}

/** Remove up to `n` columns of leading whitespace, splitting tabs when needed. */
export function stripColumns(line: string, n: number): string {
	let col = 0;
	let i = 0;
	while (i < line.length && col < n) {
		const ch = line[i];
		if (ch === " ") {
			col++;
			i++;
		} else if (ch === "\t") {
			const w = 4 - (col % 4);
			if (col + w > n) {
				// Partially consume the tab: replace the remainder with spaces.
				const rest = col + w - n;
				return " ".repeat(rest) + line.slice(i + 1);
			}
			col += w;
			i++;
		} else break;
	}
	return line.slice(i);
}

export function escapeAttr(v: string): string {
	return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

export function unescapeHtml(v: string): string {
	return v
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&");
}

/** Parse `key="value" key2='v' flag` attribute strings. */
export function parseAttrs(src: string): Record<string, string> {
	const out: Record<string, string> = {};
	const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(src))) {
		const val = m[2] ?? m[3] ?? m[4] ?? "";
		out[m[1].toLowerCase()] = unescapeHtml(val);
	}
	return out;
}

export function attrsToString(attrs: Record<string, string | undefined>): string {
	return Object.entries(attrs)
		.filter(([, v]) => v !== undefined && v !== "")
		.map(([k, v]) => ` ${k}="${escapeAttr(String(v))}"`)
		.join("");
}

/** Longest run of a character inside a string (used to pick safe fence lengths). */
export function longestRun(s: string, ch: string): number {
	let best = 0;
	let cur = 0;
	for (const c of s) {
		if (c === ch) {
			cur++;
			if (cur > best) best = cur;
		} else cur = 0;
	}
	return best;
}

/** Wrap text in a code span with a delimiter that is safe for its content. */
export function codeSpan(text: string): string {
	const n = longestRun(text, "`") + 1;
	const fence = "`".repeat(n);
	const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
	return fence + pad + text + pad + fence;
}

export function trimTrailing(s: string): string {
	return s.replace(/[ \t]+$/gm, "").replace(/\n+$/, "");
}

/** Compact Notion ID (32 hex chars) from a URL, dashed or undashed id. */
export function extractNotionId(input: string | undefined | null): string | null {
	if (!input) return null;
	const s = String(input).trim();
	const dashed = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(s);
	if (dashed) return dashed[1].replace(/-/g, "").toLowerCase();
	const plain = /(?:^|[^0-9a-f])([0-9a-f]{32})(?:[^0-9a-f]|$)/i.exec(s);
	if (plain) return plain[1].toLowerCase();
	return null;
}

export function dashId(id: string): string {
	const c = id.replace(/-/g, "");
	if (c.length !== 32) return id;
	return `${c.slice(0, 8)}-${c.slice(8, 12)}-${c.slice(12, 16)}-${c.slice(16, 20)}-${c.slice(20)}`;
}

export function notionPageUrl(id: string): string {
	return `https://www.notion.so/${id.replace(/-/g, "")}`;
}

/** Strip volatile query strings (pre-signed S3 parameters) so file URLs compare stably. */
export function stableUrl(url: string): string {
	if (/X-Amz-|Signature=|Expires=|amazonaws\.com|notion-static|file\.notion\.so|notionusercontent/i.test(url)) {
		const q = url.indexOf("?");
		if (q >= 0) {
			const base = url.slice(0, q);
			// Keep "table"/"id" style params Notion uses for its own file proxy, drop signatures.
			const params = url
				.slice(q + 1)
				.split("&")
				.filter((p) => /^(id|table|spaceId|name)=/.test(p));
			return params.length ? `${base}?${params.join("&")}` : base;
		}
	}
	return url;
}

/** Make a string safe as a file/folder name on Windows, macOS, Linux, Android and iOS. */
export function safeFileName(name: string, fallback = "Untitled"): string {
	let s = name
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\p{Cc}/gu, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[. ]+$/, "");
	if (!s) s = fallback;
	if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `${s}_`;
	if (s.length > 180) s = s.slice(0, 180).trim();
	return s;
}

export function sleep(ms: number): Promise<void> {
	return new Promise((r) => window.setTimeout(r, ms));
}

export function chunkArray<T>(arr: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
	return out;
}

/** True if the string consists only of emoji (and joiners / variation selectors). */
export function isOnlyEmoji(s: string): boolean {
	const t = s.trim();
	if (!t) return false;
	return /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3|[#*0-9]|\p{Emoji_Modifier}|\s)+$/u.test(t) &&
		/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(t);
}

/** Front-matter value → text (objects as JSON, never "[object Object]"). */
export function toText(v: unknown): string {
	if (v == null) return "";
	if (typeof v === "string") return v;
	if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
	if (v instanceof Date) return v.toISOString();
	return JSON.stringify(v) ?? "";
}
