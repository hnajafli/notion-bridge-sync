import assert from "node:assert/strict";
import { FakeNotion, FakeVault, MemStorage, TestUI } from "./fakes";
import { SyncEngine, splitFrontmatter } from "../src/sync/engine";
import { SyncState } from "../src/sync/state";
import { LinkStore } from "../src/sync/links";

const settings = { idKey: "notion-id", urlKey: "notion-url", rootMode: "page" as const, rootPageId: "", fallbackParentId: "", pullFolder: "", excludeFolders: ["_templates"], downloadAssets: true, renameOnPull: true, syncProperties: true, folderNotes: true, subpageLinks: false, linkInFrontmatter: false, newNoteTarget: "auto" as const, newNoteParentId: "" };
function setup() {
  const notion = new FakeNotion(); const vault = new FakeVault(); const ui = new TestUI();
  const root = notion.addPage("Vault", "");
  const engine = new SyncEngine(notion as any, vault, new SyncState(new MemStorage()), { ...settings, rootPageId: root }, ui, new LinkStore({ pages: {}, folders: {} }, () => {}));
  return { notion, vault, ui, engine, root };
}
let pass = 0; const t = async (name: string, fn: () => Promise<void>) => { try { await fn(); pass++; console.log("✓", name); } catch (e) { console.log("✗", name); console.log(e); process.exitCode = 1; } };

const NOTE = `# Başlıq

Bir **qalın** söz və \`kod\` burada.

| Ad      | Dəyər |
| ------- | ----- |
| Port    | 8080  |

![[shekil.png|Şəkil 1]]

> [!tip] Məsləhət
> Callout mətni

- bir
- iki
	- iç

Link: [[Digər]]`;

(async () => {
  await t("push new note creates page, uploads image, links", async () => {
    const { notion, vault, engine } = setup();
    vault.files.set("Kurslar/Dərs 1.md", NOTE); vault.bins.set("_attachments/shekil.png", new ArrayBuffer(3));
    const r = await engine.push("Kurslar/Dərs 1.md");
    assert.equal(r.status, "created", JSON.stringify(r));
    const id = engine.idOf("Kurslar/Dərs 1.md")!; assert.ok(id);
    assert.equal(vault.frontmatter("Kurslar/Dərs 1.md"), null, "no properties added to the note");
    const page = notion.pages.get(id);
    assert.match(page.markdown, /<b>qalın<\/b>/);
    assert.match(page.markdown, /prod-files-secure/); assert.doesNotMatch(page.markdown, /NBASSET/);
    assert.equal(notion.uploads, 1);
    // folder page created
    assert.ok([...notion.pages.values()].some((p) => p.properties.title.title[0].plain_text === "Kurslar"));
  });

  await t("second push with no changes does nothing", async () => {
    const { notion, vault, engine } = setup();
    vault.files.set("A.md", NOTE); vault.bins.set("_attachments/shekil.png", new ArrayBuffer(3));
    await engine.push("A.md"); notion.resign(); notion.calls = []; notion.edits = [];
    const r = await engine.push("A.md");
    assert.equal(r.status, "unchanged", JSON.stringify(r));
    assert.equal(notion.edits.length, 0);
  });

  await t("editing one paragraph sends a single small edit; image untouched", async () => {
    const { notion, vault, engine } = setup();
    vault.files.set("A.md", NOTE); vault.bins.set("_attachments/shekil.png", new ArrayBuffer(3));
    await engine.push("A.md"); notion.resign(); notion.edits = []; const uploads = notion.uploads;
    vault.files.set("A.md", vault.files.get("A.md")!.replace("Bir **qalın** söz", "İki **qalın** söz"));
    const r = await engine.push("A.md");
    assert.equal(r.status, "pushed", JSON.stringify(r));
    assert.equal(notion.edits.length, 1, JSON.stringify(notion.edits));
    assert.match(notion.edits[0].new_str, /İki/); assert.doesNotMatch(notion.edits[0].old_str, /Başlıq|Port/);
    assert.equal(notion.uploads, uploads);
  });

  await t("pull after a Notion edit only changes that block; local formatting kept", async () => {
    const { notion, vault, engine } = setup();
    vault.files.set("A.md", NOTE); vault.bins.set("_attachments/shekil.png", new ArrayBuffer(3));
    await engine.push("A.md");
    const id = engine.idOf("A.md")!; const p = notion.pages.get(id);
    p.markdown = p.markdown.replace("Callout mətni", "Yeni callout mətni"); p.last_edited_time = notion.tick(); notion.resign();
    const r = await engine.pull(id);
    assert.equal(r.status, "pulled", JSON.stringify(r));
    const body = splitFrontmatter(vault.files.get("A.md")!).body;
    assert.match(body, /\| Ad      \| Dəyər \|/); // padding preserved (untouched block)
    assert.match(body, /!\[\[shekil.png\|Şəkil 1\]\]/); // original embed preserved
    assert.match(body, /Yeni callout mətni/);
    assert.match(body, /Bir \*\*qalın\*\* söz və `kod`/);
  });

  await t("both sides changed → conflict callback", async () => {
    const { notion, vault, engine, ui } = setup();
    vault.files.set("A.md", NOTE); vault.bins.set("_attachments/shekil.png", new ArrayBuffer(3));
    await engine.push("A.md");
    const id = engine.idOf("A.md")!; const p = notion.pages.get(id);
    p.markdown = p.markdown.replace("bir", "BİR"); p.last_edited_time = notion.tick();
    vault.files.set("A.md", vault.files.get("A.md")!.replace("iki", "İKİ"));
    ui.answer = "skip";
    const r = await engine.sync("A.md");
    assert.equal(r.status, "skipped"); assert.equal(ui.conflicts.length, 1);
  });

  await t("pull new page with child pages → folder note + children", async () => {
    const { notion, vault, engine, root } = setup();
    const course = notion.addPage("Kurs", "Kurs haqqında **məlumat**", { type: "page_id", page_id: root });
    notion.addPage("Dərs 1", "Mətn 1", { type: "page_id", page_id: course });
    notion.addPage("Dərs 2", "<callout icon=\"⚠️\" color=\"orange_bg\">\nDiqqət\n</callout>", { type: "page_id", page_id: course });
    const res = await engine.pullMany([course], { recursive: true });
    assert.deepEqual(res.map((r) => r.status), ["pulled", "pulled", "pulled"], JSON.stringify(res));
    assert.ok(vault.files.has("Kurs/Kurs.md"), [...vault.files.keys()].join(","));
    assert.ok(vault.files.has("Kurs/Dərs 1.md"));
    assert.match(vault.files.get("Kurs/Dərs 2.md")!, /> \[!warning\] ⚠️\n> Diqqət/);
    assert.doesNotMatch(vault.files.get("Kurs/Kurs.md")!, /Dərs 1/);
  });

  await t("existing identical note links without changes (first contact)", async () => {
    const { notion, vault, engine, root } = setup();
    const id = notion.addPage("Qeyd", "Salam **dünya**\n\n- a\n- b", { type: "page_id", page_id: root });
    vault.files.set("Qeyd.md", "Salam **dünya**\n\n- a\n- b\n");
    notion.edits = [];
    const r = await engine.push("Qeyd.md");
    assert.equal(r.status, "linked", JSON.stringify(r));
    assert.equal(notion.edits.length, 0);
    assert.equal(engine.idOf("Qeyd.md")!, id);
  });

  await t("first contact with different content asks; 'local' overwrites minimal", async () => {
    const { notion, vault, engine, root, ui } = setup();
    notion.addPage("Qeyd", "Salam **dünya**\n\n- a\n- b", { type: "page_id", page_id: root });
    vault.files.set("Qeyd.md", "Salam **dünya**\n\n- a\n- b\n- c\n");
    ui.answer = "local"; notion.edits = [];
    const r = await engine.push("Qeyd.md");
    assert.equal(r.status, "pushed", JSON.stringify(r)); assert.equal(ui.conflicts.length, 1);
    assert.equal(notion.edits.length, 1); assert.doesNotMatch(notion.edits[0].old_str + notion.edits[0].new_str, /Salam/);
  });

  await t("workspace pull then push of untouched vault does nothing", async () => {
    const { notion, vault, engine, root } = setup();
    notion.addPage("Qeyd A", "A mətn", { type: "page_id", page_id: root });
    notion.addPage("Qeyd B", "B **mətn**\n\n<toggle>\n<b>Sual</b>\n\nCavab\n</toggle>", { type: "page_id", page_id: root });
    const r1 = await engine.pullWorkspace();
    assert.ok(r1.some((r) => r.status === "pulled"));
    notion.edits = []; notion.resign();
    const r2 = await engine.pushMany(engine.notesIn(""));
    assert.ok(r2.every((r) => r.status === "unchanged"), JSON.stringify(r2));
    assert.equal(notion.edits.length, 0);
    const r3 = await engine.pullWorkspace();
    assert.ok(r3.every((r) => r.status === "unchanged" || r.status === "skipped"), JSON.stringify(r3));
  });

  await t("wikilinks to synced notes become mentions and come back as links", async () => {
    const { notion, vault, engine } = setup();
    vault.files.set("Digər.md", "Hədəf qeyd"); vault.files.set("A.md", "Bax: [[Digər]] və [[Digər|bura]]");
    await engine.push("Digər.md"); await engine.push("A.md");
    const id = engine.idOf("A.md")!; const did = engine.idOf("Digər.md")!;
    assert.match(notion.pages.get(id).markdown, new RegExp(`<mention url="https://www.notion.so/${did}">Digər</mention>`));
    const p = notion.pages.get(id); p.markdown = p.markdown.replace("Bax:", "Baxın:"); p.last_edited_time = notion.tick();
    await engine.pull(id);
    assert.match(vault.files.get("A.md")!, /Baxın: \[\[Digər\]\] və \[\[Digər\|bura\]\]/);
  });

  await t("link existing (importer-style differences) then local edit touches only that block", async () => {
    const { notion, vault, engine, root } = setup();
    const md = `<callout icon="📌" color="gray_bg">\n<p />\n\n> <span color="yellow_bg">Hədəf mətni</span>\n</callout>\n\n- [x] <b>CKA</b> almaq\n- [ ] <b>CKAD</b> almaq\n\n<p />\n\nSon paraqraf`;
    const id = notion.addPage("Hədəflər", md, { type: "page_id", page_id: root });
    const local = "> [!note] 📌\n> \n> > ==Hədəf mətni==\n\n- [x] **CKA** almaq\n- [ ] **CKAD** almaq\n\nSon paraqraf\n";
    vault.files.set("Hədəflər.md", local);
    const r = await engine.linkExisting();
    assert.equal(r[0]?.status, "linked", JSON.stringify(r));
    assert.equal(splitFrontmatter(vault.files.get("Hədəflər.md")!).body, local);
    notion.edits = [];
    vault.files.set("Hədəflər.md", vault.files.get("Hədəflər.md")!.replace("Son paraqraf", "Son paraqraf (yeni)"));
    const p = await engine.push("Hədəflər.md");
    assert.equal(p.status, "pushed", JSON.stringify(p));
    assert.equal(notion.edits.length, 1, JSON.stringify(notion.edits));
    assert.doesNotMatch(notion.edits[0].old_str, /callout|CKA/);
    assert.match(notion.pages.get(id).markdown, /<callout icon="📌" color="gray_bg">/);
  });

  console.log(`\n${pass} passed`);
})();
