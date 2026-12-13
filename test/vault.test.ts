import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { FakeNotion, FakeVault, MemStorage, TestUI } from "./fakes";
import { SyncEngine, splitFrontmatter, normBody } from "../src/sync/engine";
import { SyncState } from "../src/sync/state";
import { LinkStore } from "../src/sync/links";
import { parseBlocks } from "../src/core/parser";

function walk(d: string, out: string[] = []) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p, out); else if (p.endsWith(".md")) out.push(p); } return out; }
(async () => {
  const notion = new FakeNotion(); const vault = new FakeVault(); const ui = new TestUI();
  const root = notion.addPage("Vault", "");
  const engine = new SyncEngine(notion as any, vault, new SyncState(new MemStorage()), { idKey: "notion-id", urlKey: "notion-url", rootMode: "page", rootPageId: root, fallbackParentId: "", pullFolder: "", excludeFolders: [], downloadAssets: true, renameOnPull: true, syncProperties: true, folderNotes: true, subpageLinks: false, linkInFrontmatter: false, newNoteTarget: "auto" as const, newNoteParentId: "" }, ui, new LinkStore({ pages: {}, folders: {} }, () => {}));
  const base = process.env.VAULT || (require("fs").existsSync("test/fixtures/vault") ? "test/fixtures/vault" : "test/fixtures/demo-vault");
  if (!require("fs").existsSync(base)) { console.log("(vault fixtures not present – skipped)"); return; }
  for (const f of walk(base)) vault.files.set(relative(base, f), readFileSync(f, "utf8").replace(/\r\n/g, "\n"));
  // attachments referenced by embeds
  for (const c of vault.files.values()) for (const m of c.matchAll(/!\[\[([^\]|#]+)/g)) if (/\.(png|jpe?g|gif|webp|svg)$/i.test(m[1])) vault.bins.set(`_attachments/${m[1].split("/").pop()}`, new ArrayBuffer(4));
  const before = new Map([...vault.files].map(([k, v]) => [k, splitFrontmatter(v).body]));
  const t0 = Date.now();
  const res = await engine.pushMany(engine.notesIn(""), { conflictPolicy: "local" });
  const counts: Record<string, number> = {}; for (const r of res) counts[r.status] = (counts[r.status] ?? 0) + 1;
  console.log("push:", counts, `${Date.now() - t0}ms`, "uploads", notion.uploads);
  for (const r of res) if (r.status === "error") console.log(r);
  assert.ok(!res.some((r) => r.status === "error"));
  // Bodies unchanged by push (only front matter added).
  for (const [k, v] of vault.files) if (before.has(k)) assert.equal(normBody(splitFrontmatter(v).body), normBody(before.get(k)!), k);
  // Simulate Notion re-signing URLs, then pull everything back: nothing should change.
  notion.resign();
  for (const p of notion.pages.values()) p.last_edited_time = notion.tick();
  const pulled = await engine.pullMany([...vault.files.keys()].map((k) => engine.idOf(k)!).filter(Boolean));
  const pc: Record<string, number> = {}; for (const r of pulled) pc[r.status] = (pc[r.status] ?? 0) + 1;
  console.log("pull:", pc);
  let diffs = 0;
  for (const [k, v] of vault.files) if (before.has(k) && normBody(splitFrontmatter(v).body) !== normBody(before.get(k)!)) { diffs++; console.log("CHANGED by pull:", k); const a = normBody(before.get(k)!).split("\n"), b = normBody(splitFrontmatter(v).body).split("\n"); let shown = 0; for (let i = 0; i < Math.max(a.length, b.length) && shown < 6; i++) if (a[i] !== b[i]) { shown++; console.log("   L" + i, JSON.stringify(a[i])?.slice(0, 120), "\n   =>", JSON.stringify(b[i])?.slice(0, 120)); } }
  assert.equal(diffs, 0);
  // Edit one block in Notion for every page; pull → exactly one local block differs per note.
  let edited = 0;
  for (const [k] of vault.files) {
    const id = engine.idOf(k); if (!id) continue; const p = notion.pages.get(id);
    const chunks = parseBlocks(p.markdown, "notion").map((b) => b.raw);
    const i = chunks.findIndex((c) => /^[A-ZƏÜÖİa-zəüöşçğı]/.test(c) && !c.includes("<"));
    if (i < 0) continue;
    chunks[i] = chunks[i] + " (Notion-da düzəldildi)"; p.markdown = chunks.join("\n\n"); p.last_edited_time = notion.tick(); edited++;
  }
  const pulled2 = await engine.pullMany([...vault.files.keys()].map((k) => engine.idOf(k)!).filter(Boolean));
  let wrong = 0;
  for (const [k, v] of vault.files) {
    if (!before.has(k)) continue;
    const a = parseBlocks(normBody(before.get(k)!), "obsidian").map((b) => b.raw); const b = parseBlocks(normBody(splitFrontmatter(v).body), "obsidian").map((x) => x.raw);
    const changed = b.filter((x) => !a.includes(x));
    if (changed.length > 1) { wrong++; console.log("more than one block changed:", k, changed.map((c) => c.slice(0, 80))); }
  }
  console.log("edited pages", edited, "pull2", pulled2.filter((r) => r.status === "pulled").length, "notes with >1 changed block", wrong);
  assert.equal(wrong, 0);
  // Push again: no Notion edits expected except none (local unchanged since pull).
  notion.edits = [];
  const res3 = await engine.pushMany(engine.notesIn(""));
  assert.ok(res3.every((r) => r.status === "unchanged"), JSON.stringify(res3.filter((r) => r.status !== "unchanged")));
  console.log("✓ full vault round trip", "API calls:", notion.calls.length);
})();
