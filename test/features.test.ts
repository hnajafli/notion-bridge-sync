import assert from "node:assert/strict";
import { FakeNotion, FakeVault, MemStorage, TestUI } from "./fakes";
import { SyncEngine, splitFrontmatter, splitNotionPath } from "../src/sync/engine";
import { SyncState } from "../src/sync/state";
import { LinkStore } from "../src/sync/links";
import { NotionApi } from "../src/notion/api";

const base = { idKey: "notion-id", urlKey: "notion-url", rootMode: "page" as const, rootPageId: "", fallbackParentId: "", pullFolder: "", excludeFolders: ["_templates"], downloadAssets: true, renameOnPull: true, syncProperties: true, folderNotes: true, subpageLinks: false, linkInFrontmatter: false, newNoteTarget: "auto" as const, newNoteParentId: "" };
function setup(extra: Partial<typeof base> = {}) {
  const notion = new FakeNotion(); const vault = new FakeVault(); const ui = new TestUI() as TestUI & { regions?: any; target?: any };
  (ui as any).resolveRegions = async (_p: string, regions: any[]) => { ui.regions = regions; return (ui as any).regionAnswer ?? regions.map(() => "both"); };
  const root = notion.addPage("Vault", "");
  const links = new LinkStore({ pages: {}, folders: {} }, () => {});
  const engine = new SyncEngine(notion as any, vault, new SyncState(new MemStorage()), { ...base, rootPageId: root, ...extra } as any, ui, links);
  return { notion, vault, ui, engine, root, links };
}
let pass = 0; const t = async (name: string, fn: () => Promise<void>) => { try { await fn(); pass++; console.log("✓", name); } catch (e) { console.log("✗", name); console.log(e); process.exitCode = 1; } };
const title = (n: FakeNotion, id: string) => n.pages.get(id).properties.title.title[0].plain_text;

(async () => {
  await t("API: empty page is created without markdown_version (Notion rejects it)", async () => {
    const sent: any[] = [];
    const api = new NotionApi(async (req) => { sent.push(JSON.parse(String(req.body))); return { status: 200, headers: {}, text: "{}", json: { id: "x" }, arrayBuffer: new ArrayBuffer(0) }; }, { token: "t", version: "2026-12-01", rps: 1000 });
    await api.createPage({ page_id: "a".repeat(32) }, "Boş", "");
    await api.createPage({ page_id: "a".repeat(32) }, "Dolu", "Mətn");
    assert.ok(!("markdown_version" in sent[0]) && !("markdown" in sent[0]), JSON.stringify(sent[0]));
    assert.equal(sent[1].markdown, "Mətn"); assert.equal(sent[1].markdown_version, "v2");
  });

  await t("empty note (only properties) can be pushed", async () => {
    const { notion, vault, engine } = setup();
    vault.files.set("A/Boş.md", "---\ntags: [x]\n---\n");
    const r = await engine.push("A/Boş.md");
    assert.equal(r.status, "created", JSON.stringify(r));
    assert.equal(vault.files.get("A/Boş.md"), "---\ntags: [x]\n---\n", "note untouched, no notion-id property");
  });

  await t("push under a chosen page and remember it for the folder", async () => {
    const { notion, vault, engine, root } = setup();
    const target = notion.addPage("Seçilmiş", "", { type: "page_id", page_id: root });
    vault.files.set("Qovluq/Bir.md", "bir"); vault.files.set("Qovluq/İki.md", "iki");
    const r = await engine.push("Qovluq/Bir.md", engine.newRun({ target: { kind: "under", pageId: target, remember: true } }));
    assert.equal(r.status, "created");
    assert.equal(notion.pages.get(engine.idOf("Qovluq/Bir.md")!).parent.page_id, target);
    await engine.push("Qovluq/İki.md");
    assert.equal(notion.pages.get(engine.idOf("Qovluq/İki.md")!).parent.page_id, target, "second note follows the remembered folder target");
  });

  await t("ask mode: chooseTarget is used; cancel creates nothing", async () => {
    const { notion, vault, engine, ui } = setup({ newNoteTarget: "ask" });
    let asked: any = null; (ui as any).chooseTarget = async (info: any) => { asked = info; return { kind: "cancel" }; };
    vault.files.set("X/Y/Not.md", "mətn");
    const before = notion.pages.size;
    const r = await engine.push("X/Y/Not.md");
    assert.equal(r.status, "skipped"); assert.equal(notion.pages.size, before); assert.equal(asked.autoLabel, "X/Y");
  });

  await t("push into an existing page (first contact → keep Obsidian)", async () => {
    const { notion, vault, engine, ui, root } = setup();
    const page = notion.addPage("Köhnə", "Köhnə mətn\n\nİkinci paraqraf", { type: "page_id", page_id: root });
    vault.files.set("Yeni.md", "Yeni mətn\n\nİkinci paraqraf");
    ui.answer = "local";
    const r = await engine.pushInto("Yeni.md", page);
    assert.equal(r.status, "pushed", JSON.stringify(r));
    assert.match(notion.pages.get(page).markdown, /Yeni mətn/); assert.doesNotMatch(notion.pages.get(page).markdown, /Köhnə mətn/);
    assert.equal(engine.idOf("Yeni.md"), page);
  });

  await t("pull a chosen page into an empty note", async () => {
    const { notion, vault, engine, root, ui } = setup();
    const page = notion.addPage("Mənbə", "Notion **mətni**", { type: "page_id", page_id: root });
    vault.files.set("Boş qeyd.md", "---\ncssclasses: [a]\n---\n");
    const r = await engine.pullInto("Boş qeyd.md", page);
    assert.equal(r.status, "pulled", JSON.stringify(r)); assert.equal(ui.conflicts.length, 0);
    const c = vault.files.get("Boş qeyd.md") ?? [...vault.files.entries()].find(([k]) => k.includes("Mənbə"))?.[1];
    assert.match(c!, /cssclasses/); assert.match(c!, /Notion \*\*mətni\*\*/);
  });

  await t("both changed on different blocks → merge keeps both changes on both sides", async () => {
    const { notion, vault, engine, ui } = setup();
    vault.files.set("M.md", "Birinci\n\nİkinci\n\nÜçüncü");
    await engine.push("M.md"); const id = engine.idOf("M.md")!; const p = notion.pages.get(id);
    p.markdown = p.markdown.replace("Üçüncü", "Üçüncü (Notion)"); p.last_edited_time = notion.tick();
    vault.files.set("M.md", vault.files.get("M.md")!.replace("Birinci", "Birinci (Obsidian)"));
    ui.answer = "merge" as any;
    const r = await engine.sync("M.md");
    assert.equal(r.status, "merged", JSON.stringify(r));
    const body = splitFrontmatter(vault.files.get("M.md")!).body;
    assert.match(body, /Birinci \(Obsidian\)/); assert.match(body, /Üçüncü \(Notion\)/);
    assert.match(notion.pages.get(id).markdown, /Birinci \(Obsidian\)/); assert.match(notion.pages.get(id).markdown, /Üçüncü \(Notion\)/);
    const again = await engine.sync("M.md"); assert.equal(again.status, "unchanged", JSON.stringify(again));
  });

  await t("both changed the same block → asks per region; Notion choice wins there", async () => {
    const { notion, vault, engine, ui } = setup();
    vault.files.set("M.md", "A\n\nB\n\nC");
    await engine.push("M.md"); const id = engine.idOf("M.md")!; const p = notion.pages.get(id);
    p.markdown = p.markdown.replace("B", "B-notion"); p.last_edited_time = notion.tick();
    vault.files.set("M.md", "A\n\nB-obsidian\n\nC (yerli)");
    ui.answer = "merge" as any; (ui as any).regionAnswer = ["remote"];
    const r = await engine.sync("M.md");
    assert.equal(r.status, "merged", JSON.stringify(r)); assert.equal(ui.regions.length, 1);
    const body = splitFrontmatter(vault.files.get("M.md")!).body;
    assert.match(body, /B-notion/); assert.doesNotMatch(body, /B-obsidian/);
  });

  await t("links follow renames and moves; deletion unlinks", async () => {
    const { vault, engine, links } = setup();
    vault.files.set("A.md", "x"); await engine.push("A.md"); const id = engine.idOf("A.md")!;
    links.renamed("A.md", "Yeni/A2.md"); assert.equal(engine.idOf("Yeni/A2.md"), id); assert.equal(engine.idOf("A.md"), null);
    links.renamed("Yeni", "Köhnə"); assert.equal(engine.idOf("Köhnə/A2.md"), id);
    links.deleted("Köhnə"); assert.equal(engine.idOf("Köhnə/A2.md"), null);
  });

  await t("auto sync: new note → same path in Notion; new Notion page → same path in vault (folders created)", async () => {
    const { notion, vault, engine, root } = setup();
    // Existing structure: vault folder a/b ↔ Notion a/b
    vault.files.set("a/b/Mövcud.md", "mövcud"); await engine.push("a/b/Mövcud.md");
    const aId = [...notion.pages.values()].find((p) => title(notion, p.id) === "a")!.id;
    const bId = [...notion.pages.values()].find((p) => title(notion, p.id) === "b")!.id;
    const since = Date.now() - 1000;
    // New in Obsidian
    vault.files.set("a/b/Yeni yerli.md", "yerli mətn"); vault.times.set("a/b/Yeni yerli.md", { ctime: Date.now(), mtime: Date.now() });
    vault.files.set("c/d/Dərin.md", "dərin"); vault.times.set("c/d/Dərin.md", { ctime: Date.now(), mtime: Date.now() });
    vault.files.set("Köhnə.md", "köhnə qeyd"); vault.times.set("Köhnə.md", { ctime: 1, mtime: 1 });
    // New in Notion: a/b/salam and a/x/y (x,y new)
    const salam = notion.addPage("salam", "Salam Notion", { type: "page_id", page_id: bId }); notion.pages.get(salam).created_time = new Date().toISOString();
    const x = notion.addPage("x", "", { type: "page_id", page_id: aId }); notion.pages.get(x).created_time = new Date().toISOString();
    const y = notion.addPage("y", "Y mətni", { type: "page_id", page_id: x }); notion.pages.get(y).created_time = new Date().toISOString();
    const old = notion.addPage("köhnə səhifə", "old", { type: "page_id", page_id: root }); notion.pages.get(old).created_time = "2020-01-01T00:00:00.000Z";
    const res = await engine.autoSync({ since, includeOld: false, push: true, pull: true });
    assert.ok(!res.some((r) => r.status === "error"), JSON.stringify(res));
    assert.equal(notion.pages.get(engine.idOf("a/b/Yeni yerli.md")!).parent.page_id, bId, "same path in Notion");
    const cId = [...notion.pages.values()].find((p) => title(notion, p.id) === "c");
    const dPage = notion.pages.get(notion.pages.get(engine.idOf("c/d/Dərin.md")!).parent.page_id);
    assert.ok(cId && title(notion, dPage.id) === "d" && dPage.parent.page_id === cId.id, "missing path pages created");
    assert.equal(engine.idOf("Köhnə.md"), null, "old unlinked notes left alone");
    assert.match(vault.files.get("a/b/salam.md") ?? "", /Salam Notion/, [...vault.files.keys()].join(" | "));
    assert.match(vault.files.get("a/x/y.md") ?? "", /Y mətni/, [...vault.files.keys()].join(" | "));
    assert.ok(![...vault.files.keys()].some((k) => k.includes("köhnə səhifə")), "old Notion pages left alone");
    const res2 = await engine.autoSync({ since, includeOld: false, push: true, pull: true });
    assert.ok(res2.every((r) => r.status === "unchanged" || r.status === "skipped"), JSON.stringify(res2));
  });

  await t("auto sync: both sides changed same block → conflict, nothing overwritten", async () => {
    const { notion, vault, engine } = setup();
    vault.files.set("K.md", "A\n\nB"); await engine.push("K.md"); const id = engine.idOf("K.md")!; const p = notion.pages.get(id);
    p.markdown = p.markdown.replace("B", "B-n"); p.last_edited_time = notion.tick();
    vault.files.set("K.md", "A\n\nB-o");
    const res = await engine.autoSync({ since: 0, includeOld: false, push: true, pull: true });
    assert.ok(res.some((r) => r.status === "conflict" && r.path === "K.md"), JSON.stringify(res));
    assert.match(vault.files.get("K.md")!, /B-o/); assert.match(notion.pages.get(id).markdown, /B-n/);
  });

  await t("overview lists Obsidian-only, Notion-only and linked states", async () => {
    const { notion, vault, engine, root } = setup();
    vault.files.set("Bağlı.md", "x"); await engine.push("Bağlı.md");
    vault.files.set("Yalnız yerli.md", "y");
    notion.addPage("Yalnız Notion", "z", { type: "page_id", page_id: root });
    vault.files.set("Bağlı.md", "x dəyişdi");
    const ov = await engine.overview();
    assert.deepEqual(ov.localOnly, ["Yalnız yerli.md"]);
    assert.ok(ov.notionOnly.some((p) => title(notion, p.id) === "Yalnız Notion"));
    const l = ov.linked.find((x) => x.path === "Bağlı.md")!; assert.equal(l.local, true); assert.equal(l.remote, false);
  });


  await t("custom Notion path: missing pages are created once, existing ones reused", async () => {
    const notion0 = new FakeNotion(); void notion0;
    const { notion, vault, engine } = setup({ rootMode: "workspace" as any });
    const courses = notion.addPage("10 Courses", "");
    const inbox = notion.addPage("00 Inbox", "");
    (engine as any).settings.fallbackParentId = inbox;
    const pagesTitled = (name: string) => [...notion.pages.values()].filter((p) => p.properties.title.title[0].plain_text === name);
    vault.files.set("X/Bir.md", "bir"); vault.files.set("X/İki.md", "iki");
    const segs = splitNotionPath("10 Courses / Kubernetes › Notlar");
    assert.deepEqual(segs, ["10 Courses", "Kubernetes", "Notlar"]);
    const before = await engine.previewNotionPath(segs);
    assert.equal(before.base, null); assert.equal(before.parts[0].id, courses); assert.equal(before.parts[1].id, null); assert.equal(before.parts[2].id, null);
    const r1 = await engine.push("X/Bir.md", engine.newRun({ target: { kind: "path", segments: segs } }));
    assert.equal(r1.status, "created", JSON.stringify(r1));
    const notlar = notion.pages.get(r1.pageId!).parent.page_id;
    assert.equal(title(notion, notlar), "Notlar");
    const kube = notion.pages.get(notlar).parent.page_id;
    assert.equal(title(notion, kube), "Kubernetes"); assert.equal(notion.pages.get(kube).parent.page_id, courses);
    const r2 = await engine.push("X/İki.md", engine.newRun({ target: { kind: "path", segments: ["10 courses", "kubernetes", "notlar"] } }));
    assert.equal(notion.pages.get(r2.pageId!).parent.page_id, notlar, "same path (any letter case) → same page");
    assert.equal(pagesTitled("Kubernetes").length, 1); assert.equal(pagesTitled("Notlar").length, 1);
    const after = await engine.previewNotionPath(segs);
    assert.ok(after.parts.every((x) => x.id), JSON.stringify(after));
    assert.ok((await engine.suggestNotionPath(["10 Courses"], "kub")).includes("Kubernetes"));
    assert.ok((await engine.suggestNotionPath([], "10")).includes("10 Courses"));
  });

  await t("custom Notion path not starting at a top-level page goes under the fallback page", async () => {
    const { notion, vault, engine } = setup({ rootMode: "workspace" as any });
    const inbox = notion.addPage("00 Inbox", "");
    (engine as any).settings.fallbackParentId = inbox;
    const pv = await engine.previewNotionPath(["Yeni bölmə", "Alt"]);
    assert.equal(pv.base, "00 Inbox"); assert.ok(pv.parts.every((x) => !x.id));
    vault.files.set("Q/Not.md", "mətn");
    const r = await engine.push("Q/Not.md", engine.newRun({ target: { kind: "path", segments: ["Yeni bölmə", "Alt"], remember: true } }));
    const alt = notion.pages.get(r.pageId!).parent.page_id; const bolme = notion.pages.get(alt).parent.page_id;
    assert.equal(title(notion, alt), "Alt"); assert.equal(title(notion, bolme), "Yeni bölmə"); assert.equal(notion.pages.get(bolme).parent.page_id, inbox);
    vault.files.set("Q/Digər.md", "başqa");
    const r2 = await engine.push("Q/Digər.md");
    assert.equal(notion.pages.get(r2.pageId!).parent.page_id, alt, "remembered for the folder");
  });

  await t("custom Notion path in root-page mode starts under the root page", async () => {
    const { notion, vault, engine, root } = setup();
    vault.files.set("Not.md", "x");
    const r = await engine.push("Not.md", engine.newRun({ target: { kind: "path", segments: ["A", "B"] } }));
    const b = notion.pages.get(r.pageId!).parent.page_id; const a = notion.pages.get(b).parent.page_id;
    assert.equal(title(notion, b), "B"); assert.equal(title(notion, a), "A"); assert.equal(notion.pages.get(a).parent.page_id, root);
  });

  await t("pull into a new vault path: folders are created, sub pages nest below", async () => {
    const { notion, vault, engine, root } = setup();
    const top = notion.addPage("Mövzu", "Əsas mətn", { type: "page_id", page_id: root });
    const child = notion.addPage("Alt mövzu", "Alt mətn", { type: "page_id", page_id: top });
    const res = await engine.pullMany([top], { recursive: true, folder: "/Kurslar/Yeni qovluq/" });
    assert.ok(res.every((r) => r.status === "pulled"), JSON.stringify(res));
    assert.equal(engine.idOf("Kurslar/Yeni qovluq/Mövzu/Mövzu.md"), top, [...vault.files.keys()].join(" | "));
    assert.equal(engine.idOf("Kurslar/Yeni qovluq/Mövzu/Alt mövzu.md"), child, [...vault.files.keys()].join(" | "));
  });

  await t("pull into an existing folder keeps sub pages under the chosen folder only", async () => {
    const { notion, vault, engine, root } = setup();
    vault.files.set("Mövcud/qeyd.md", "x");
    const page = notion.addPage("Tək", "Mətn", { type: "page_id", page_id: root });
    const res = await engine.pullMany([page], { folder: "Mövcud" });
    assert.equal(res[0].status, "pulled"); assert.equal(engine.idOf("Mövcud/Tək.md"), page, [...vault.files.keys()].join(" | "));
  });

  console.log(`\n${pass} passed`);
})();
