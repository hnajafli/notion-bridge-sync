// Notion database properties ⇄ Obsidian front matter.

import type { NotionProperty } from "../notion/api";
import { toText } from "../core/util";

type Fm = Record<string, unknown>;

function rich(arr: unknown): string {
	return ((arr as { plain_text?: string }[]) ?? []).map((t) => t.plain_text ?? "").join("");
}

/** Notion property → front-matter value (null = skip). */
export function propToValue(p: NotionProperty): unknown {
	const v = p[p.type];
	switch (p.type) {
		case "rich_text":
			return rich(v);
		case "number":
			return v ?? null;
		case "select":
		case "status":
			return (v as { name?: string } | null)?.name ?? null;
		case "multi_select":
			return ((v as { name: string }[]) ?? []).map((o) => o.name);
		case "checkbox":
			return !!v;
		case "date": {
			const d = v as { start?: string; end?: string | null } | null;
			if (!d?.start) return null;
			return d.end ? `${d.start} → ${d.end}` : d.start;
		}
		case "url":
		case "email":
		case "phone_number":
			return v ?? null;
		case "people":
			return ((v as { name?: string; id: string }[]) ?? []).map((u) => u.name ?? u.id);
		case "relation":
			return ((v as { id: string }[]) ?? []).map((r) => r.id.replace(/-/g, ""));
		case "formula": {
			const f = v as { type: string; [k: string]: unknown } | null;
			if (!f) return null;
			const val = f[f.type];
			if (f.type === "date") return (val as { start?: string } | null)?.start ?? null;
			return val ?? null;
		}
		case "rollup": {
			const r = v as { type: string; [k: string]: unknown } | null;
			if (!r) return null;
			if (r.type === "array") return ((r.array as NotionProperty[]) ?? []).map(propToValue);
			return r[r.type] ?? null;
		}
		case "created_time":
		case "last_edited_time":
			return v ?? null;
		case "unique_id": {
			const u = v as { prefix?: string | null; number?: number } | null;
			return u ? `${u.prefix ? u.prefix + "-" : ""}${u.number}` : null;
		}
		case "files":
			return ((v as { name: string }[]) ?? []).map((f) => f.name);
		default:
			return null;
	}
}

const WRITABLE = new Set(["rich_text", "number", "select", "status", "multi_select", "checkbox", "date", "url", "email", "phone_number"]);

/** Front-matter value → Notion property payload (null = cannot / need not write). */
export function valueToProp(type: string, value: unknown): unknown {
	if (!WRITABLE.has(type)) return null;
	switch (type) {
		case "rich_text":
			return { rich_text: value == null ? [] : [{ type: "text", text: { content: toText(value).slice(0, 2000) } }] };
		case "number": {
			const n = typeof value === "number" ? value : value == null || value === "" ? null : Number(value);
			return { number: n === null || Number.isNaN(n) ? null : n };
		}
		case "select":
			return { select: value == null || value === "" ? null : { name: toText(value).replace(/,/g, " ") } };
		case "status":
			return value == null || value === "" ? null : { status: { name: toText(value) } };
		case "multi_select": {
			const arr = Array.isArray(value) ? value : value == null || value === "" ? [] : toText(value).split(",");
			return { multi_select: arr.map((x) => ({ name: toText(x).trim().replace(/,/g, " ") })).filter((o) => o.name) };
		}
		case "checkbox":
			return { checkbox: value === true || value === "true" || value === 1 };
		case "date": {
			if (value == null || value === "") return { date: null };
			const s = value instanceof Date ? value.toISOString().slice(0, 10) : toText(value);
			const [start, end] = s.split("→").map((x) => x.trim());
			return { date: { start, end: end || null } };
		}
		case "url":
		case "email":
		case "phone_number":
			return { [type]: value == null || value === "" ? null : toText(value) };
	}
	return null;
}

/** Front matter derived from a database page (title excluded). */
export function propsToFrontmatter(props: Record<string, NotionProperty>): Fm {
	const out: Fm = {};
	for (const [name, p] of Object.entries(props)) {
		if (p.type === "title") continue;
		const v = propToValue(p);
		if (v === null || v === undefined || (Array.isArray(v) && v.length === 0) || v === "") continue;
		out[name] = v;
	}
	return out;
}

export function stableStringify(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
	if (v && typeof v === "object") {
		return `{${Object.keys(v)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
			.join(",")}}`;
	}
	return JSON.stringify(v ?? null);
}

/** The writable subset of front matter that maps onto this page's properties. */
export function syncedProps(fm: Fm, props: Record<string, NotionProperty>): Fm {
	const out: Fm = {};
	for (const [name, p] of Object.entries(props)) {
		if (!WRITABLE.has(p.type)) continue;
		if (name in fm) out[name] = fm[name];
	}
	return out;
}
