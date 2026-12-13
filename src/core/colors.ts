// Colour, callout and code-language tables shared by both conversion directions.
// The Notion palette is the same one used by the vault's `native-quote-colors`
// plugin and `notion-quote.css` snippet, so colours survive a round trip exactly.

export const NOTION_COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export type NotionColorName = (typeof NOTION_COLORS)[number];

export const NOTION_TEXT_HEX: Record<NotionColorName, string> = {
	gray: "#787774",
	brown: "#9f6b53",
	orange: "#d9730d",
	yellow: "#cb912f",
	green: "#448361",
	blue: "#337ea9",
	purple: "#9065b0",
	pink: "#c14c8a",
	red: "#d44c47",
};

export const NOTION_BG_HEX: Record<NotionColorName, string> = {
	gray: "#f1f1ef",
	brown: "#f4eeee",
	orange: "#fbecdd",
	yellow: "#fbf3db",
	green: "#edf3ec",
	blue: "#e7f3f8",
	purple: "#f6f3f9",
	pink: "#faf1f5",
	red: "#fdebec",
};

/** Power Tables cell backgrounds (`<span class="ptb" style="background:#...">`). */
export const PTB_BG_HEX: Record<NotionColorName, string> = {
	gray: "#F1F1F4",
	brown: "#F4EEEE",
	orange: "#FCE9DC",
	yellow: "#FDF3D7",
	green: "#E2F5EA",
	blue: "#E3F0FC",
	purple: "#EFEAFC",
	pink: "#FCE7F3",
	red: "#FDE8E6",
};

const CSS_NAMED: Record<string, string> = {
	red: "#ff0000", orange: "#ffa500", yellow: "#ffff00", green: "#008000", lime: "#00ff00",
	blue: "#0000ff", navy: "#000080", teal: "#008080", cyan: "#00ffff", aqua: "#00ffff",
	purple: "#800080", violet: "#ee82ee", magenta: "#ff00ff", fuchsia: "#ff00ff", pink: "#ffc0cb",
	brown: "#a52a2a", gray: "#808080", grey: "#808080", silver: "#c0c0c0", black: "#000000",
	white: "#ffffff", gold: "#ffd700", indigo: "#4b0082", maroon: "#800000", olive: "#808000",
	coral: "#ff7f50", salmon: "#fa8072", crimson: "#dc143c", tomato: "#ff6347", orchid: "#da70d6",
	khaki: "#f0e68c", tan: "#d2b48c", sienna: "#a0522d", chocolate: "#d2691e", skyblue: "#87ceeb",
};

/** Obsidian theme colour variables and the vault's own txt-/bg- classes. */
const VAR_COLORS: Record<string, NotionColorName> = {
	red: "red", orange: "orange", yellow: "yellow", green: "green", cyan: "blue", blue: "blue",
	purple: "purple", pink: "pink", sky: "blue", teal: "green", amber: "yellow", rose: "red",
	violet: "purple", gray: "gray", grey: "gray", brown: "brown",
};

function hexToRgb(hex: string): [number, number, number] | null {
	let h = hex.trim().replace(/^#/, "");
	if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split("").map((c) => c + c).join("");
	if (h.length === 8) h = h.slice(0, 6);
	if (!/^[0-9a-f]{6}$/i.test(h)) return null;
	return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
	r /= 255; g /= 255; b /= 255;
	const max = Math.max(r, g, b), min = Math.min(r, g, b);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	let h: number;
	if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
	else if (max === g) h = (b - r) / d + 2;
	else h = (r - g) / d + 4;
	return [h * 60, s, l];
}

function parseCssColor(value: string): [number, number, number] | null | NotionColorName {
	const v = value.trim().toLowerCase();
	const varMatch = /var\(\s*--(?:color-)?([a-z]+)/.exec(v);
	if (varMatch) return VAR_COLORS[varMatch[1]] ?? null;
	if ((NOTION_COLORS as readonly string[]).includes(v)) return v as NotionColorName;
	if (v === "grey") return "gray";
	if (v.startsWith("#")) return hexToRgb(v);
	const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v);
	if (rgb) return [+rgb[1], +rgb[2], +rgb[3]];
	if (VAR_COLORS[v]) return VAR_COLORS[v];
	if (CSS_NAMED[v]) return hexToRgb(CSS_NAMED[v]);
	return null;
}

/**
 * Map any CSS colour to the closest Notion colour name. Returns null for
 * black / white / near-neutral text colours that should stay "default".
 */
export function nearestNotionColor(value: string, kind: "text" | "bg"): NotionColorName | null {
	const parsed = parseCssColor(value);
	if (!parsed) return null;
	if (typeof parsed === "string") return parsed;
	// Exact palette hits first (Notion text, Notion bg, Power Tables bg).
	const hex = "#" + parsed.map((n) => n.toString(16).padStart(2, "0")).join("").toLowerCase();
	for (const name of NOTION_COLORS) {
		if (NOTION_TEXT_HEX[name] === hex || NOTION_BG_HEX[name] === hex || PTB_BG_HEX[name].toLowerCase() === hex) return name;
	}
	const [h, s, l] = rgbToHsl(...parsed);
	if (l > 0.97 || l < 0.06) return null; // white / black
	if (s < 0.12) return kind === "text" && l < 0.35 ? null : "gray";
	if (h >= 15 && h < 45 && ((s < 0.45 && l < 0.75) || l < 0.38)) return "brown";
	if (h >= 345 || h < 15) return "red";
	if (h < 40) return "orange";
	if (h < 65) return "yellow";
	if (h < 170) return "green";
	if (h < 250) return "blue";
	if (h < 295) return "purple";
	return "pink";
}

export function isNotionColor(v: string | undefined | null): v is NotionColorName {
	return !!v && (NOTION_COLORS as readonly string[]).includes(v);
}

/** Split a Notion colour attribute ("red", "red_bg", "red_background") into parts. */
export function parseNotionColor(attr: string | undefined): { name: NotionColorName; bg: boolean } | null {
	if (!attr) return null;
	const m = /^([a-z]+?)(?:_(?:bg|background))?$/.exec(attr.trim().toLowerCase());
	if (!m || !isNotionColor(m[1])) return null;
	return { name: m[1], bg: /_(bg|background)$/.test(attr) };
}

// ---------------------------------------------------------------------------
// Callouts
// ---------------------------------------------------------------------------

export interface CalloutStyle {
	icon: string;
	color: NotionColorName;
	/** Fold sign used when a coloured Notion toggle is pulled back as this type. */
	fold: "+" | "-";
}

/** Canonical Obsidian callout types → Notion icon + background colour. */
export const CALLOUT_STYLES: Record<string, CalloutStyle> = {
	note: { icon: "✏️", color: "blue", fold: "+" },
	abstract: { icon: "📋", color: "blue", fold: "+" },
	info: { icon: "ℹ️", color: "blue", fold: "+" },
	todo: { icon: "☑️", color: "blue", fold: "+" },
	tip: { icon: "💡", color: "green", fold: "+" },
	important: { icon: "❗", color: "green", fold: "+" },
	success: { icon: "✅", color: "green", fold: "+" },
	question: { icon: "❓", color: "yellow", fold: "-" },
	warning: { icon: "⚠️", color: "orange", fold: "+" },
	failure: { icon: "❌", color: "red", fold: "+" },
	danger: { icon: "⚡", color: "red", fold: "+" },
	bug: { icon: "🐞", color: "red", fold: "+" },
	example: { icon: "📑", color: "purple", fold: "+" },
	quote: { icon: "💬", color: "gray", fold: "+" },
};

export const CALLOUT_ALIASES: Record<string, string> = {
	summary: "abstract", tldr: "abstract", hint: "tip", check: "success", done: "success",
	help: "question", faq: "question", caution: "warning", attention: "warning", fail: "failure",
	missing: "failure", error: "danger", cite: "quote",
};

/**
 * Emoji → callout type, used when pulling Notion callouts. Only the default
 * icons are mapped, so a custom icon (🔥, 📌 …) keeps the note's own type and
 * round-trips through the title instead.
 */
const ICON_TO_TYPE: Record<string, string> = Object.fromEntries(
	Object.entries({
		note: "✏️", abstract: "📋", info: "ℹ️", todo: "☑️", tip: "💡", important: "❗", success: "✅",
		question: "❓", warning: "⚠️", failure: "❌", danger: "⚡", bug: "🐞", example: "📑", quote: "💬",
	}).flatMap(([type, icon]) => [[icon, type], [icon.replace(/\ufe0f/g, ""), type]]),
);

export function canonicalCalloutType(type: string): string {
	const t = type.toLowerCase();
	return CALLOUT_ALIASES[t] ?? t;
}

export function calloutStyle(type: string): CalloutStyle | null {
	return CALLOUT_STYLES[canonicalCalloutType(type)] ?? null;
}

export function calloutTypeForIcon(icon: string | undefined): string | null {
	if (!icon) return null;
	const t = icon.trim();
	return ICON_TO_TYPE[t] ?? ICON_TO_TYPE[t.replace(/️/g, "")] ?? null;
}

/** Default type for a coloured Notion toggle / callout whose icon is unknown. */
export function calloutTypeForColor(color: NotionColorName | null): string {
	switch (color) {
		case "blue": return "info";
		case "green": return "tip";
		case "yellow": return "question";
		case "orange": return "warning";
		case "red": return "danger";
		case "purple": return "example";
		default: return "note";
	}
}

// ---------------------------------------------------------------------------
// Code block languages
// ---------------------------------------------------------------------------

const NOTION_LANGS = new Set([
	"abap", "agda", "arduino", "ascii art", "assembly", "bash", "basic", "bnf", "c", "c#", "c++", "clojure",
	"coffeescript", "coq", "css", "dart", "dhall", "diff", "docker", "ebnf", "elixir", "elm", "erlang", "f#",
	"flow", "fortran", "gherkin", "glsl", "go", "graphql", "groovy", "haskell", "hcl", "html", "idris", "java",
	"javascript", "json", "julia", "kotlin", "latex", "less", "lisp", "livescript", "llvm ir", "lua", "makefile",
	"markdown", "markup", "matlab", "mathematica", "mermaid", "nix", "notion formula", "objective-c", "ocaml",
	"pascal", "perl", "php", "plain text", "powershell", "prolog", "protobuf", "purescript", "python", "r",
	"racket", "reason", "ruby", "rust", "sass", "scala", "scheme", "scss", "shell", "smalltalk", "solidity",
	"sql", "swift", "toml", "typescript", "vb.net", "verilog", "vhdl", "visual basic", "webassembly", "xml",
	"yaml", "java/c/c++/c#",
]);

const LANG_ALIASES: Record<string, string> = {
	sh: "shell", zsh: "shell", console: "shell", terminal: "shell", js: "javascript", jsx: "javascript",
	mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "typescript", py: "python", python3: "python",
	yml: "yaml", ps: "powershell", ps1: "powershell", pwsh: "powershell", dockerfile: "docker", md: "markdown",
	txt: "plain text", text: "plain text", plain: "plain text", plaintext: "plain text", "": "plain text",
	cs: "c#", csharp: "c#", cpp: "c++", cc: "c++", h: "c", hpp: "c++", rb: "ruby", rs: "rust", kt: "kotlin",
	golang: "go", tex: "latex", katex: "latex", htm: "html", svg: "xml", ini: "toml", conf: "plain text",
	nginx: "plain text", apache: "plain text", jinja: "plain text", jinja2: "plain text", hcl2: "hcl",
	terraform: "hcl", tf: "hcl", vb: "visual basic", objc: "objective-c", proto: "protobuf", make: "makefile",
	dataview: "plain text", dataviewjs: "javascript", base: "yaml", query: "plain text", vtable: "plain text",
	json5: "json", jsonc: "json", env: "shell", properties: "plain text", log: "plain text", csv: "plain text",
};

/** Obsidian fence info → Notion code language (unknown → plain text). */
export function toNotionLang(info: string): string {
	const lang = info.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
	// "plain text" arrives from Notion imports as two words.
	if (/^plain(\s+text)?$/i.test(info.trim())) return "plain text";
	if (NOTION_LANGS.has(lang)) return lang;
	if (LANG_ALIASES[lang] !== undefined) return LANG_ALIASES[lang];
	return "plain text";
}

/** Notion code language → Obsidian fence language. */
export function toObsidianLang(lang: string): string {
	const l = lang.trim().toLowerCase();
	if (!l || l === "plain text" || l === "plain") return "";
	if (l === "c#") return "csharp";
	if (l === "c++") return "cpp";
	if (l === "f#") return "fsharp";
	if (l === "objective-c") return "objectivec";
	if (l === "visual basic" || l === "vb.net") return "vbnet";
	if (l === "llvm ir") return "llvm";
	if (l === "ascii art") return "";
	if (l === "notion formula") return "";
	if (l === "java/c/c++/c#") return "java";
	return l.replace(/\s+/g, "-");
}
