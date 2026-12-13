// Load main.js with a stubbed "obsidian" module and exercise onload / settings / menus.
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><body></body>", { url: "https://localhost/" });
global.window = dom.window; global.document = dom.window.document; global.navigator = dom.window.navigator;
global.HTMLElement = dom.window.HTMLElement; global.Event = dom.window.Event;
const proto = dom.window.HTMLElement.prototype;
proto.createEl = function (tag, o = {}) { const el = document.createElement(tag); if (o.text) el.textContent = o.text; if (o.cls) el.className = o.cls; if (o.type) el.type = o.type; if (o.placeholder) el.placeholder = o.placeholder; this.appendChild(el); return el; };
proto.createDiv = function (o = {}) { return this.createEl("div", o); };
proto.empty = function () { this.innerHTML = ""; }; proto.setText = function (t) { this.textContent = t; }; proto.addClass = function (c) { this.classList.add(c); };
proto.setAttr = function (k, v) { this.setAttribute(k, v); }; proto.onClickEvent = function (f) { this.addEventListener("click", f); }; proto.getText = function () { return this.textContent; };
const Module = require("module"); const orig = Module._load;
const files = new Map();
const folders = ["", "10 Courses", "10 Courses/Kubernetes", ".obsidian"];
class TAbstractFile { constructor(path) { this.path = path; this.name = path.split("/").pop(); } }
class TFile extends TAbstractFile { constructor(p) { super(p); this.extension = p.split(".").pop(); this.basename = this.name.replace(/\.[^.]+$/, ""); } }
class TFolder extends TAbstractFile { isRoot() { return this.path === ""; } }
const events = {};
const app = {
  vault: { configDir: ".obsidian", getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith(".md")).map((p) => new TFile(p)), getAbstractFileByPath: (p) => files.has(p) ? new TFile(p) : folders.includes(p) ? new TFolder(p) : null, read: async (f) => files.get(f.path), cachedRead: async (f) => files.get(f.path), modify: async (f, d) => files.set(f.path, d), create: async (p, d) => files.set(p, d), on: (n, cb) => ({ n, cb }), getAllLoadedFiles: () => folders.map((f) => new TFolder(f)), adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }), mkdir: async () => {}, write: async () => {}, read: async () => "" } },
  metadataCache: { on: () => ({}), getFileCache: (f) => ({ frontmatter: /notion-id: (\w+)/.test(files.get(f.path) || "") ? { "notion-id": RegExp.$1 } : undefined }), getFirstLinkpathDest: () => null },
  workspace: { on: (n, cb) => { (events[n] ||= []).push(cb); return {}; }, onLayoutReady: (cb) => cb(), getActiveFile: () => new TFile("Qeyd.md"), getActiveViewOfType: () => null, iterateAllLeaves: () => {}, getLeavesOfType: () => [], getRightLeaf: () => null, getLeaf: () => ({ setViewState: async () => {} }), revealLeaf: () => {} },
  fileManager: { processFrontMatter: async () => {}, generateMarkdownLink: (f) => `[[${f.basename}]]`, getAvailablePathForAttachment: async (n) => n },
  secretStorage: { s: {}, getSecret(id) { return this.s[id] ?? null; }, setSecret(id, v) { this.s[id] = v; } },
};
class Component { registerEvent() {} register() {} }
class Plugin extends Component { constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; this.commands = []; } registerView() {} registerInterval(i) { return i; } async loadData() { return {}; } async saveData(d) { this.saved = d; } addCommand(c) { this.commands.push(c); } addSettingTab(t) { this.tab = t; } addRibbonIcon() { return document.createElement("div"); } addStatusBarItem() { return document.body.createDiv(); } }
class Setting { constructor(el) { this.el = el.createDiv(); } setName() { return this; } setDesc() { return this; } setHeading() { return this; }
  addText(cb) { const c = { inputEl: document.createElement("input"), setPlaceholder() { return c; }, setValue() { return c; }, onChange() { return c; } }; cb(c); return this; }
  addTextArea(cb) { return this.addText(cb); } addToggle(cb) { const c = { setValue() { return c; }, onChange() { return c; } }; cb(c); return this; }
  addDropdown(cb) { const c = { addOptions() { return c; }, setValue() { return c; }, onChange() { return c; } }; cb(c); return this; }
  addSlider(cb) { const c = { setLimits() { return c; }, setValue() { return c; }, setDynamicTooltip() { return c; }, onChange() { return c; } }; cb(c); return this; }
  addButton(cb) { const c = { setButtonText() { return c; }, onClick() { return c; }, setCta() { return c; } }; cb(c); return this; } }
class PluginSettingTab { constructor(app, plugin) { this.app = app; this.containerEl = document.createElement("div"); } }
class Modal { constructor(app) { this.app = app; this.contentEl = document.createElement("div"); this.modalEl = document.createElement("div"); Modal.last = this; } open() { this.onOpen(); } close() { this.onClose(); } setTitle() { return this; } }
class SuggestModal extends Modal { setPlaceholder(p) { this.placeholder = p; } open() { SuggestModal.last = this; } onClose() {} close() { this.onClose(); } }
class Notice { constructor(m) { Notice.last = m; } hide() {} }
class Menu { constructor() { this.items = []; } addItem(cb) { const i = { setTitle: (t) => { i.t = t; return i; }, setIcon: () => i, setSection: () => i, onClick: () => i }; cb(i); this.items.push(i.t); return this; } addSeparator() { return this; } showAtMouseEvent() {} }
class ButtonComponent { constructor() {} setButtonText() { return this; } onClick() { return this; } setCta() { return this; } setIcon() { return this; } setTooltip() { return this; } }
class ItemView { constructor(leaf) { this.leaf = leaf; this.contentEl = document.createElement('div'); } }
const stub = { ItemView, WorkspaceLeaf: class {}, Plugin, PluginSettingTab, Setting, Modal, Notice, Menu, TFile, TFolder, TAbstractFile, ButtonComponent, FuzzySuggestModal: Modal, SuggestModal, requireApiVersion: () => true, getLanguage: () => "en", MarkdownView: class {}, App: class {}, normalizePath: (p) => p.replace(/\/+/g, "/").replace(/^\/|\/$/g, ""), requestUrl: async () => ({ status: 401, json: { code: "unauthorized", message: "API token is invalid." }, text: "", headers: {} }) };
Module._load = function (req, ...rest) { if (req === "obsidian") return stub; return orig.call(this, req, ...rest); };
const P = require("../main.js").default;
(async () => {
  files.set("Qeyd.md", "Salam");
  const plugin = new P(app, { id: "notion-bridge-sync", dir: ".obsidian/plugins/notion-bridge-sync", version: "1.0.0" });
  await plugin.onload();
  console.log("commands:", plugin.commands.map((c) => c.id).join(", "));
  plugin.tab.display();
  console.log("settings rendered, elements:", plugin.tab.containerEl.querySelectorAll("*").length);
  const menu = new Menu(); events["file-menu"][0](menu, new TFile("Qeyd.md")); console.log("file menu:", menu.items.join(" | "));
  const fm = new Menu(); events["files-menu"][0](fm, [new TFile("Qeyd.md"), new TFile("B.md")]); console.log("files menu:", fm.items.join(" | "));
  // command without token → notice
  plugin.commands.find((c) => c.id === "push-current").checkCallback(false); await new Promise((r) => setTimeout(r, 10));
  console.log("notice:", Notice.last);
  plugin.setToken("ntn_test"); await plugin.saveSettings(); console.log("token stored in secret storage:", app.secretStorage.getSecret("notion-bridge-token"), "data.json token:", JSON.stringify(plugin.saved.token));
  // push with invalid token → error notice (not crash)
  plugin.settings.newNoteTarget = "auto"; await plugin.saveSettings();
  await plugin.pushFile(new TFile("Qeyd.md")); console.log("notice:", Notice.last);
  await plugin.refreshStatus(); console.log("status bar ok");
  const um = new Menu(); events["file-menu"][0](um, new TFile("Qeyd.md")); console.log("unlinked note menu:", um.items.join(" | "));
  plugin.settings.autoSync = true; plugin.scheduleAutoSync(); await plugin.runAutoSync(true); console.log("auto sync ran:", Notice.last.split("\n")[0]);
  // Push "choose location" dialog: new-location box is prefilled with the vault folder.
  files.set("10 Courses/Kubernetes/Yeni.md", "x");
  void plugin.pushFileChoosing(new TFile("10 Courses/Kubernetes/Yeni.md")); await new Promise((r) => setTimeout(r, 1500));
  const tm = Modal.last; const pin = tm.contentEl.querySelector(".nb-path-input");
  console.log("target dialog: new-location box", !!tm.contentEl.querySelector(".nb-newloc"), "prefill:", pin && pin.value, "| preview:", tm.contentEl.querySelector(".nb-path-preview").textContent.slice(0, 60));
  tm.close();
  // Pull "choose folder" dialog: existing folders + create a new path.
  void plugin.pullIdsIntoFolder(["0123456789abcdef0123456789abcdef"]);
  const vm = SuggestModal.last;
  const show = (q) => vm.getSuggestions(q).map((i) => (i.create ? "+" : "") + (i.path || "/")).join(", ");
  console.log("folder dialog '':", show("")); console.log("folder dialog 'kub':", show("kub")); console.log("folder dialog '10 Courses/Yeni/Alt':", show(" /10 Courses//Yeni/Alt/ ")); console.log("folder dialog '10 Courses/Kubernetes':", show("10 Courses/Kubernetes"));
  const el = document.createElement("div"); vm.renderSuggestion({ path: "10 Courses/Yeni/Alt", create: true }, el); console.log("create row:", el.textContent);
  vm.close(); await new Promise((r) => setTimeout(r, 10));
  process.exit(0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
