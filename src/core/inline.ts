// Inline (span-level) conversion between Obsidian Markdown and Notion-flavoured Markdown.

import { NOTION_BG_HEX, NOTION_TEXT_HEX, nearestNotionColor, parseNotionColor } from "./colors";
import { codeSpan, parseAttrs, unescapeHtml } from "./util";

const PH = "\u0000";

interface Protected {
	text: string;
	restore: (s: string) => string;
}

/** Replace code spans and inline math with placeholders so later regexes cannot touch them. */
function protect(text: string, opts: { htmlCode: boolean; transformCode?: (inner: string, raw: string) => string; transformMath?: (raw: string) => string }): Protected {
	const store: string[] = [];
	const put = (s: string) => {
		store.push(s);
		return `${PH}${store.length - 1}${PH}`;
	};
	let t = text;
	// Backtick code spans.
	t = t.replace(/(`+)([\s\S]*?[^`]|[^`])\1(?!`)/g, (raw: string, _f: string, inner: string) => put(opts.transformCode ? opts.transformCode(inner, raw) : raw));
	if (opts.htmlCode) {
		t = t.replace(/<code>([\s\S]*?)<\/code>/gi, (_raw: string, inner: string) => put(codeSpan(unescapeHtml(inner))));
	}
	// Inline math $…$ (not $$, not escaped, not currency like "$5 and $10").
	t = t.replace(/(^|[^\\$])\$(?![\s$])((?:\\.|[^$\n\\])+?)\$(?![$\d])/g, (all, pre: string, inner: string) => {
		if (/[\s\\]$/.test(inner)) return all; // closing $ must follow a non-space
		const raw = `$${inner}$`;
		return pre + put(opts.transformMath ? opts.transformMath(raw) : raw);
	});
	return {
		text: t,
		restore: (s: string) => {
			let out = s;
			// Restore repeatedly in case placeholders were nested.
			for (let k = 0; k < 3 && out.includes(PH); k++) {
				out = out.replace(new RegExp(`${PH}(\\d+)${PH}`, "g"), (_m, n) => store[+n]);
			}
			return out;
		},
	};
}

// ---------------------------------------------------------------------------
// Obsidian → Notion
// ---------------------------------------------------------------------------

export interface LinkTarget {
	/** Notion URL to mention, or null if the target is not synced. */
	url: string | null;
	label: string;
	/** For external links: keep as normal Markdown link. */
	external?: boolean;
}

export interface ToNotionInlineCtx {
	resolveWikilink(target: string, alias: string | undefined, sub: string | undefined): LinkTarget;
	/** Called for inline images/embeds that cannot live inside text. */
	inlineEmbed?(target: string, alias: string | undefined): string;
	/** "table": use <br /> for line breaks instead of hard breaks. */
	mode?: "block" | "table";
}

const NOTION_INLINE_TAGS = new Set(["b", "i", "s", "u", "span", "mention", "date", "link-preview", "code", "br", "equation"]);

function styleColors(style: string): { fg: string | null; bg: string | null } {
	const fg = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style);
	const bg = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(style);
	return { fg: fg ? fg[1].trim() : null, bg: bg ? bg[1].trim() : null };
}


/** Convert Obsidian inline HTML (spans, font, mark, kbd …) to Notion inline tags. */
function convertHtmlToNotion(text: string, mode: "block" | "table"): string {
	const stack: string[] = [];
	return text.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g, (raw: string, close: string, nameRaw: string, attrStr: string | undefined, selfClose: string, offset: number, whole: string) => {
		if (offset > 0 && whole[offset - 1] === "\\") return raw; // already escaped
		const name = nameRaw.toLowerCase();
		if (close) {
			if (["span", "font", "mark", "b", "strong", "i", "em", "s", "del", "strike", "u", "kbd", "sup", "sub", "a", "ins", "small", "big", "cite", "q", "abbr", "code"].includes(name)) {
				return stack.pop() ?? "";
			}
			return `\\${raw}`;
		}
		const attrs = parseAttrs(attrStr ?? "");
		const push = (open: string, closeStr: string) => {
			if (!selfClose) stack.push(closeStr);
			return open;
		};
		switch (name) {
			case "br":
				return mode === "table" ? "<br />" : "\\\n";
			case "b":
			case "strong":
				return push("<b>", "</b>");
			case "i":
			case "em":
			case "cite":
				return push("<i>", "</i>");
			case "s":
			case "del":
			case "strike":
				return push("<s>", "</s>");
			case "u":
			case "ins":
				return push("<u>", "</u>");
			case "small":
			case "big":
			case "abbr":
			case "q":
				return push("", "");
			case "kbd":
			case "code":
				return push("`", "`");
			case "sup":
				return push("$^{\\text{", "}}$");
			case "sub":
				return push("$_{\\text{", "}}$");
			case "a":
				if (attrs.href) return push("[", `](${attrs.href})`);
				return push("", "");
			case "mark": {
				const c = attrs.style ? styleColors(attrs.style) : { fg: null, bg: null };
				const bg = c.bg ? nearestNotionColor(c.bg, "bg") : "yellow";
				return push(`<span color="${bg ?? "yellow"}_bg">`, "</span>");
			}
			case "font": {
				const col = attrs.color ? nearestNotionColor(attrs.color, "text") : null;
				return col ? push(`<span color="${col}">`, "</span>") : push("", "");
			}
			case "span": {
				const c = attrs.style ? styleColors(attrs.style) : { fg: null, bg: null };
				// Vault classes: txt-sky / bg-sky style helpers.
				const cls = attrs.class ?? "";
				const clsFg = /(?:^|\s)txt-([a-z]+)/.exec(cls);
				const clsBg = /(?:^|\s)bg-([a-z]+)/.exec(cls);
				const fg = c.fg ? nearestNotionColor(c.fg, "text") : clsFg ? nearestNotionColor(`var(--${clsFg[1]})`, "text") : null;
				const bg = c.bg ? nearestNotionColor(c.bg, "bg") : clsBg ? nearestNotionColor(`var(--${clsBg[1]})`, "bg") : null;
				if (fg && bg) return push(`<span color="${bg}_bg"><span color="${fg}">`, "</span></span>");
				if (bg) return push(`<span color="${bg}_bg">`, "</span>");
				if (fg) return push(`<span color="${fg}">`, "</span>");
				return push("", "");
			}
			case "img":
				return attrs.src ? `[${attrs.alt || "image"}](${attrs.src})` : "";
			default:
				// Unknown tag-like text (e.g. <pod-name>, <VirtualHost>) must stay literal.
				return `\\${raw}`;
		}
	});
}

export function obsidianInlineToNotion(text: string, ctx: ToNotionInlineCtx): string {
	const mode = ctx.mode ?? "block";
	const p = protect(text, { htmlCode: false });
	let t = p.text;

	// Inline Obsidian comments and block ids.
	t = t.replace(/( ?)%%[\s\S]*?%%( ?)/g, (_m, a: string, b: string) => (a && b ? " " : ""));
	t = t.replace(/[ \t]+\^[A-Za-z0-9-]+[ \t]*$/gm, "");

	// HTML spans / font / mark / kbd / sup / br … (before we emit Notion tags ourselves).
	t = convertHtmlToNotion(t, mode);

	// Embeds that appear inside running text.
	t = t.replace(/!\[\[([^\]|#^]*)(#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m: string, target: string, _sub: string | undefined, alias: string | undefined) =>
		ctx.inlineEmbed ? ctx.inlineEmbed(target.trim(), alias) : alias || target,
	);
	// Wikilinks.
	t = t.replace(/\[\[([^\]|#^]*)([#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m: string, target: string, sub: string | undefined, alias: string | undefined) => {
		const r = ctx.resolveWikilink(target.trim(), alias?.trim(), sub ? sub.replace(/^[#^]/, "") : undefined);
		if (r.url) return `<mention url="${r.url}">${escapeMentionLabel(r.label)}</mention>`;
		return r.label;
	});
	// Inline images inside text → links (Notion images are blocks).
	t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, url) => `[${alt || "image"}](${url})`);
	// Markdown links to local notes.
	t = t.replace(/(^|[^!])\[([^\]]+)\]\(([^)\s]+)\)/g, (m0, pre: string, label: string, url: string) => {
		const m = m0.slice(pre.length);
		if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("#")) return pre + m;
		const decoded = safeDecode(url).replace(/\.md$/i, "");
		const [target, sub] = decoded.split("#");
		const r = ctx.resolveWikilink(target, label, sub);
		if (r.url) return `${pre}<mention url="${r.url}">${escapeMentionLabel(label)}</mention>`;
		return pre + label;
	});

	// Highlights.
	t = t.replace(/==([^=\n](?:[^\n]*?[^=\n])?)==/g, '<span color="yellow_bg">$1</span>');

	// Footnote references (Notion only supports URL citations).
	t = t.replace(/\[\^([^\]\s]+)\](?!:)/g, (_m, id) => `\\[${id}\\]`);

	// Soft line breaks → hard breaks (Obsidian renders single newlines as breaks).
	if (mode === "table") {
		t = t.replace(/\n/g, "<br />");
	} else {
		t = t
			.split("\n")
			.map((l) => l.replace(/[ \t]+$/, ""))
			.join("\n")
			.replace(/(^|[^\\])\n/g, "$1\\\n")
			.replace(/(^|[^\\])\n/g, "$1\\\n");
	}
	return p.restore(t);
}

function escapeMentionLabel(s: string): string {
	return s.replace(/</g, "&lt;");
}

function safeDecode(s: string): string {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}

// ---------------------------------------------------------------------------
// Notion → Obsidian
// ---------------------------------------------------------------------------

export interface ToObsidianInlineCtx {
	resolveMention(url: string, label: string | undefined, attrs: Record<string, string>): string;
	mode?: "block" | "table";
}

function hoist(core: string, marker: string): string {
	const lead = /^\s*/.exec(core)![0];
	const trail = /\s*$/.exec(core)![0];
	const inner = core.slice(lead.length, core.length - trail.length);
	if (!inner) return core;
	return `${lead}${marker}${inner}${marker}${trail}`;
}

export function notionInlineToObsidian(text: string, ctx: ToObsidianInlineCtx): string {
	const mode = ctx.mode ?? "block";
	const p = protect(text, { htmlCode: true });
	let t = p.text;

	// Hard breaks.
	t = t.replace(/\\\n/g, "\n").replace(/<br\s*\/?>/gi, mode === "table" ? "<br>" : "\n");

	// Mentions, dates, link previews (self-closing or with label).
	t = t.replace(/<mention\b([^>]*?)\/>|<mention\b([^>]*)>([\s\S]*?)<\/mention>/gi, (_m: string, a1: string | undefined, a2: string | undefined, label: string | undefined) => {
		const attrs = parseAttrs(a1 ?? a2 ?? "");
		return ctx.resolveMention(attrs.url ?? "", label !== undefined ? unescapeHtml(label) : undefined, attrs);
	});
	t = t.replace(/<date\b([^>]*?)\/?>(?:<\/date>)?/gi, (_m: string, a: string) => {
		const at = parseAttrs(a);
		let s = at.start ?? "";
		if (at["start-time"]) s += ` ${at["start-time"]}`;
		if (at.end) s += ` → ${at.end}${at["end-time"] ? " " + at["end-time"] : ""}`;
		return s;
	});
	t = t.replace(/<link-preview\b([^>]*?)\/?>(?:<\/link-preview>)?/gi, (_m: string, a: string) => {
		const at = parseAttrs(a);
		return at.url ? `[${at.url}](${at.url})` : "";
	});

	// Paired formatting tags via a stack (so spaces can be hoisted out of markers).
	const out: string[] = [];
	const stack: { name: string; pos: number; close: (core: string) => string }[] = [];
	const re = /<(\/?)(b|strong|i|em|s|del|u|span)\b([^>]*)>/gi;
	let last = 0;
	let m: RegExpExecArray | null;
	let acc = "";
	while ((m = re.exec(t))) {
		acc += t.slice(last, m.index);
		last = m.index + m[0].length;
		const name = m[2].toLowerCase();
		if (!m[1]) {
			stack.push({ name, pos: acc.length, close: closerFor(name, parseAttrs(m[3])) });
		} else {
			// Pop to the matching opener.
			let k = stack.length - 1;
			while (k >= 0 && !sameTag(stack[k].name, name)) k--;
			if (k < 0) continue;
			while (stack.length > k + 1) stack.pop();
			const op = stack.pop()!;
			const core = acc.slice(op.pos);
			acc = acc.slice(0, op.pos) + op.close(core);
		}
	}
	acc += t.slice(last);
	out.push(acc);
	t = out.join("");

	// Citations [^URL] → plain links.
	t = t.replace(/\[\^(https?:\/\/[^\]]+)\]/g, (_m, url) => `[↗](${url})`);
	// Notion escapes underscores inside words (CATALINA\_HOME); Obsidian does not need that.
	t = t.replace(/([\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu, "$1_");
	if (mode === "table") t = t.replace(/\n/g, "<br>").replace(/(^|[^\\])\|/g, "$1\\|").replace(/(^|[^\\])\|/g, "$1\\|");
	return p.restore(t);
}

function sameTag(a: string, b: string): boolean {
	const norm = (x: string) => (x === "strong" ? "b" : x === "em" ? "i" : x === "del" ? "s" : x);
	return norm(a) === norm(b);
}

function closerFor(name: string, attrs: Record<string, string>): (core: string) => string {
	switch (name) {
		case "b":
		case "strong":
			return (core) => hoist(core, "**");
		case "i":
		case "em":
			return (core) => hoist(core, "*");
		case "s":
		case "del":
			return (core) => hoist(core, "~~");
		case "u":
			return (core) => (core.trim() ? `<u>${core}</u>` : core);
		case "span": {
			const c = parseNotionColor(attrs.color);
			if (!c) return (core) => core;
			if (c.bg && c.name === "yellow") return (core) => hoist(core, "==");
			if (c.bg) return (core) => (core.trim() ? `<span style="background-color:${NOTION_BG_HEX[c.name]}">${core}</span>` : core);
			return (core) => (core.trim() ? `<span style="color:${NOTION_TEXT_HEX[c.name]}">${core}</span>` : core);
		}
	}
	return (core) => core;
}

/** Plain text of an inline string (used for titles and matching). */
export function inlinePlainText(s: string): string {
	return unescapeHtml(
		s
			.replace(/<[^>]+>/g, "")
			.replace(/\*\*|__|~~|==/g, "")
			.replace(/\\([\\`*_{}[\]()#+\-.!<>|~])/g, "$1"),
	).trim();
}

/** Is the whole inline string wrapped in one bold run? Returns the inner text. */
export function fullyBold(s: string): string | null {
	const t = s.trim();
	let m = /^<b>([\s\S]*)<\/b>$/.exec(t);
	if (m && !/<\/?b>/.test(m[1])) return m[1];
	m = /^\*\*([\s\S]*)\*\*$/.exec(t);
	if (m && !m[1].includes("**")) return m[1];
	return null;
}

export { NOTION_INLINE_TAGS };
