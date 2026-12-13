import { parseBlocks } from "../src/core/parser";
import type { VaultPort, EngineUI, ConflictChoice, ConflictInfo } from "../src/sync/engine";
import type { StateStorage } from "../src/sync/state";

let idc = 1;
const newId = () => (idc++).toString(16).padStart(32, "0");

export class FakeNotion {
  pages = new Map<string, any>();
  calls: string[] = [];
  edits: any[] = [];
  uploads = 0;
  requestCount = 0;
  now = 1;
  tick() { return new Date(Date.UTC(2026, 0, 1, 0, 0, this.now++)).toISOString(); }
  // Simulate Notion re-serialising markdown: **x** → <b>x</b>, `x` → <code>x</code>
  normalize(md: string) {
    return md.split(/(```[\s\S]*?```)/).map((part, i) => i % 2 ? part : part.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/(?<!`)`([^`\n]+)`(?!`)/g, "<code>$1</code>")).join("");
  }
  addPage(title: string, markdown: string, parent: any = { type: "workspace", workspace: true }) {
    const id = newId();
    this.pages.set(id, { object: "page", id, url: `https://www.notion.so/${id}`, last_edited_time: this.tick(), parent, properties: { title: { id: "title", type: "title", title: [{ plain_text: title }] } }, markdown: this.normalize(markdown), cover: null });
    if (parent.page_id) { const p = this.pages.get(parent.page_id.replace(/-/g, "")); if (p) p.markdown += `\n\n<page url="https://www.notion.so/${id}">${title}</page>`; }
    return id;
  }
  async getPage(id: string) { this.calls.push("getPage"); const p = this.pages.get(id.replace(/-/g, "")); if (!p) { const e: any = new Error("not found"); e.status = 404; throw e; } return JSON.parse(JSON.stringify(p)); }
  async getMarkdown(id: string) { this.calls.push("getMarkdown"); const p = this.pages.get(id.replace(/-/g, "")); return { id, markdown: p.markdown, truncated: false, unknown_block_ids: [] }; }
  async createPage(parent: any, title: string, markdown: string) { this.calls.push("createPage"); const id = this.addPage(title, markdown, parent.page_id ? { type: "page_id", page_id: parent.page_id } : parent); return this.getPage(id); }
  async updatePage(id: string, patch: any) { this.calls.push("updatePage"); const p = this.pages.get(id.replace(/-/g, "")); if (patch.properties?.title) p.properties.title.title = [{ plain_text: patch.properties.title.title[0].text.content }]; p.last_edited_time = this.tick(); return this.getPage(id); }
  async updateMarkdown(id: string, updates: any[]) {
    this.calls.push("updateMarkdown"); this.edits.push(...updates);
    const p = this.pages.get(id.replace(/-/g, ""));
    for (const u of updates) {
      const first = p.markdown.indexOf(u.old_str); const second = p.markdown.indexOf(u.old_str, first + 1);
      if (first < 0 || (second >= 0 && !u.replace_all_matches)) return { markdown: p.markdown, warnings: [{ code: "no_match", message: u.old_str.slice(0, 40) }] };
      p.markdown = p.markdown.slice(0, first) + this.normalize(u.new_str) + p.markdown.slice(first + u.old_str.length);
    }
    p.last_edited_time = this.tick();
    return { markdown: p.markdown };
  }
  async replaceMarkdown(id: string, md: string) { this.calls.push("replaceMarkdown"); const p = this.pages.get(id.replace(/-/g, "")); p.markdown = this.normalize(md); p.last_edited_time = this.tick(); return { markdown: p.markdown }; }
  async search(q: string) { this.calls.push("search"); return { results: [...this.pages.values()].filter((p) => !q || p.properties.title.title[0].plain_text.toLowerCase().includes(q.toLowerCase())), has_more: false, next_cursor: null }; }
  async searchAll() { return (await this.search("")).results; }
  async listChildren(id: string) {
    this.calls.push("listChildren");
    const p = this.pages.get(id.replace(/-/g, "")); if (!p) return [];
    return parseBlocks(p.markdown, "notion").map((b: any, i: number) => {
      if (b.type === "tag" && b.name === "page") return { id: (b.attrs.url.match(/[0-9a-f]{32}/) ?? [""])[0], type: "child_page", has_children: false, child_page: { title: b.title } };
      return { id: `${id}:${i}`, type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: b.type === "paragraph" ? b.text : "" }] } };
    });
  }
  async uploadFile() { this.uploads++; return `upload${this.uploads}`; }
  async appendAfter(parent: string, after: string, children: any[]) {
    const p = this.pages.get(parent.replace(/-/g, "")); const idx = +after.split(":")[1];
    const blocks = parseBlocks(p.markdown, "notion").map((b: any) => b.raw);
    blocks.splice(idx + 1, 0, `![${children[0][children[0].type].caption?.[0]?.text.content ?? ""}](https://prod-files-secure.s3.us-west-2.amazonaws.com/x/${children[0][children[0].type].file_upload.id}/img.png?X-Amz-Signature=${Math.random()})`);
    p.markdown = blocks.join("\n\n"); return { results: [] };
  }
  async setParagraphText() {}
  async deleteBlock(id: string) { const [pid, idx] = id.split(":"); const p = this.pages.get(pid); const blocks = parseBlocks(p.markdown, "notion").map((b: any) => b.raw); blocks.splice(+idx, 1); p.markdown = blocks.join("\n\n"); }
  async download(url: string) { return { data: new TextEncoder().encode("PNG").buffer, contentType: "image/png" }; }
  async getDataSource() { return { title: [{ plain_text: "DB" }], properties: {} }; }
  async getDatabase() { return { title: [{ plain_text: "DB" }] }; }
  async queryDataSource() { return []; }
  // Simulate fresh signed URLs on every read.
  resign() { for (const p of this.pages.values()) p.markdown = p.markdown.replace(/X-Amz-Signature=[0-9.]+/g, `X-Amz-Signature=${Math.random()}`); }
}

export function parseFm(content: string): Record<string, any> | null {
  if (!content.startsWith("---\n")) return null;
  const end = content.indexOf("\n---", 4); if (end < 0) return null;
  const out: Record<string, any> = {};
  for (const line of content.slice(4, end).split("\n")) { const m = /^([^:\s][^:]*):\s*(.*)$/.exec(line); if (m) out[m[1].trim()] = m[2].trim().replace(/^"(.*)"$/, "$1"); }
  return out;
}

export class FakeVault implements VaultPort {
  files = new Map<string, string>();
  bins = new Map<string, ArrayBuffer>();
  async read(p: string) { if (!this.files.has(p)) throw new Error("missing " + p); return this.files.get(p)!; }
  async write(p: string, d: string) { this.files.set(p, d); }
  async exists(p: string) { return this.files.has(p) || this.bins.has(p); }
  async rename(a: string, b: string) { this.files.set(b, this.files.get(a)!); this.files.delete(a); }
  listMarkdown() { return [...this.files.keys()].filter((p) => p.endsWith(".md")); }
  frontmatter(p: string) { const c = this.files.get(p); return c ? parseFm(c) : null; }
  async updateFrontmatter(p: string, fn: (fm: any) => void) {
    const c = this.files.get(p)!; const fm = parseFm(c) ?? {}; fn(fm);
    const body = c.startsWith("---\n") ? c.slice(c.indexOf("\n---", 4) + 5) : c;
    this.files.set(p, `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${Array.isArray(v) ? JSON.stringify(v) : v}`).join("\n")}\n---\n${body}`);
  }
  resolveLinkpath(link: string) { for (const p of [...this.files.keys(), ...this.bins.keys()]) { const base = p.split("/").pop()!; if (base === link || base === link + ".md" || p === link || p === link + ".md") return p; } return null; }
  async readBinary(p: string) { return this.bins.get(p) ?? new ArrayBuffer(1); }
  async writeBinary(p: string, d: ArrayBuffer) { this.bins.set(p, d); }
  async attachmentPathFor(name: string) { let p = `_attachments/${name}`; let i = 1; while (this.bins.has(p)) p = `_attachments/${i++}-${name}`; return p; }
  embedFor(t: string, _n: string, cap?: string) { return `![[${t.split("/").pop()}${cap ? "|" + cap : ""}]]`; }
  linkFor(t: string, _n: string, alias?: string) { return `[[${t.split("/").pop()!.replace(/\.md$/, "")}${alias ? "|" + alias : ""}]]`; }
  async backup() {}
  times = new Map<string, { ctime: number; mtime: number }>();
  stat(p: string) { return this.files.has(p) ? (this.times.get(p) ?? { ctime: 0, mtime: 0 }) : null; }
}

export class MemStorage implements StateStorage {
  m = new Map<string, string>();
  async get(k: string) { return this.m.get(k) ?? null; }
  async set(k: string, v: string) { this.m.set(k, v); }
  async remove(k: string) { this.m.delete(k); }
}

export class TestUI implements EngineUI {
  conflicts: ConflictInfo[] = [];
  answer: ConflictChoice = "skip";
  logs: string[] = [];
  async resolveConflict(i: ConflictInfo) { this.conflicts.push(i); return this.answer; }
  log(m: string) { this.logs.push(m); }
}
