import { App, ButtonComponent, FuzzySuggestModal, Modal, Setting, SuggestModal, TFolder } from "obsidian";
import { t } from "../i18n";
import { NotionApi, NotionPage, pageTitle } from "../notion/api";
import type { ConflictChoice, ConflictInfo, ConflictRegion, NotionPathPreview, RegionChoice, SyncResult, TargetChoice } from "../sync/engine";
import { splitNotionPath } from "../sync/engine";

// ---------------------------------------------------------------------------
// Conflict
// ---------------------------------------------------------------------------

export class ConflictModal extends Modal {
	private resolved = false;
	applyAll = false;

	constructor(app: App, private info: ConflictInfo, private bulk: boolean, private done: (c: ConflictChoice, all: boolean) => void) {
		super(app);
	}

	onOpen(): void {
		const s = t();
		const { contentEl } = this;
		this.modalEl.addClass("nb-conflict-modal");
		this.setTitle(`${s.conflictTitle}: ${this.info.title}`);
		const why: Record<ConflictInfo["kind"], string> = {
			"both-changed": s.conflictBoth,
			"first-link": s.conflictFirst,
			"remote-newer": s.conflictRemoteNewer,
			"local-newer": s.conflictLocalNewer,
		};
		contentEl.createEl("p", { text: why[this.info.kind], cls: "nb-muted" });
		if (this.info.canMerge) contentEl.createEl("p", { text: s.mergeHint, cls: "nb-muted" });
		contentEl.createDiv({ text: this.info.path, cls: "nb-path" });
		const grid = contentEl.createDiv({ cls: "nb-compare" });
		const col = (label: string, text: string) => {
			const c = grid.createDiv({ cls: "nb-compare-col" });
			c.createDiv({ text: label, cls: "nb-compare-head" });
			c.createEl("pre", { text: preview(text) });
		};
		col(s.obsidianSide, this.info.local);
		col(s.notionSide, this.info.remote);
		if (this.bulk) {
			new Setting(contentEl).setName(s.applyToAll).addToggle((tg) => tg.setValue(false).onChange((v) => (this.applyAll = v)));
		}
		const bar = contentEl.createDiv({ cls: "nb-buttons" });
		const btn = (text: string, choice: ConflictChoice, cta = false) => {
			const b = new ButtonComponent(bar).setButtonText(text).onClick(() => this.finish(choice));
			if (cta) b.setCta();
		};
		if (this.info.canMerge) btn(s.merge, "merge", true);
		btn(s.keepLocal, "local", !this.info.canMerge);
		btn(s.keepRemote, "remote");
		btn(s.linkOnly, "link");
		btn(s.skip, "skip");
	}

	private finish(c: ConflictChoice): void {
		this.resolved = true;
		this.done(c, this.applyAll);
		this.close();
	}

	onClose(): void {
		if (!this.resolved) this.done("skip", false);
		this.contentEl.empty();
	}
}

function preview(text: string): string {
	const lines = text.split("\n");
	return lines.slice(0, 60).join("\n") + (lines.length > 60 ? `\n… (+${lines.length - 60})` : "");
}

// ---------------------------------------------------------------------------
// Confirm with bulk conflict policy
// ---------------------------------------------------------------------------

export class ConfirmModal extends Modal {
	private ok = false;
	policy: ConflictChoice | "ask";

	constructor(app: App, private message: string, defaultPolicy: ConflictChoice | "ask", private showPolicy: boolean, private done: (ok: boolean, policy: ConflictChoice | "ask") => void) {
		super(app);
		this.policy = defaultPolicy;
	}

	onOpen(): void {
		const s = t();
		this.setTitle(s.name);
		this.contentEl.createEl("p", { text: this.message });
		if (this.showPolicy) {
			new Setting(this.contentEl).setName(s.policyQuestion).addDropdown((d) =>
				d
					.addOptions({ ask: s.policyAsk, local: s.keepLocal, remote: s.keepRemote, link: s.linkOnly, skip: s.skip })
					.setValue(this.policy)
					.onChange((v) => (this.policy = v as ConflictChoice | "ask")),
			);
		}
		const bar = this.contentEl.createDiv({ cls: "nb-buttons" });
		new ButtonComponent(bar).setButtonText(s.confirm).setCta().onClick(() => {
			this.ok = true;
			this.close();
		});
		new ButtonComponent(bar).setButtonText(s.cancel).onClick(() => this.close());
	}

	onClose(): void {
		this.done(this.ok, this.policy);
		this.contentEl.empty();
	}
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

export class ProgressModal extends Modal {
	cancelled = false;
	private bar!: HTMLProgressElement;
	private label!: HTMLElement;
	private logEl!: HTMLElement;
	private button!: ButtonComponent;
	private finished = false;

	constructor(app: App, private heading: string) {
		super(app);
	}

	onOpen(): void {
		const s = t();
		this.setTitle(this.heading);
		this.modalEl.addClass("nb-progress-modal");
		this.label = this.contentEl.createDiv({ cls: "nb-progress-label", text: s.working });
		this.bar = this.contentEl.createEl("progress", { cls: "nb-progress" });
		this.bar.max = 1;
		this.bar.value = 0;
		this.logEl = this.contentEl.createDiv({ cls: "nb-log" });
		const bar = this.contentEl.createDiv({ cls: "nb-buttons" });
		this.button = new ButtonComponent(bar).setButtonText(s.cancel).onClick(() => {
			if (this.finished) this.close();
			else {
				this.cancelled = true;
				this.label.setText(s.cancelled);
			}
		});
	}

	update(done: number, total: number, label: string): void {
		if (!this.bar) return;
		this.bar.max = Math.max(total, 1);
		this.bar.value = done;
		this.label.setText(total ? `${done} / ${total}${label ? ` — ${label}` : ""}` : label);
	}

	log(line: string): void {
		if (!this.logEl) return;
		const el = this.logEl.createDiv({ text: line });
		if (line.startsWith("✗")) el.addClass("nb-error");
		this.logEl.scrollTop = this.logEl.scrollHeight;
	}

	finish(results: SyncResult[]): void {
		this.finished = true;
		const s = t();
		this.bar.value = this.bar.max;
		this.label.setText(`${this.cancelled ? s.cancelled : s.done}: ${summarize(results)}`);
		this.button.setButtonText(s.close);
	}
}

export function summarize(results: SyncResult[]): string {
	const s = t();
	const counts = new Map<string, number>();
	for (const r of results) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
	return [...counts.entries()].map(([k, v]) => `${v} ${s.results[k] ?? k}`).join(", ") || "0";
}

// ---------------------------------------------------------------------------
// Notion page picker (multi-select, live search)
// ---------------------------------------------------------------------------

export class PagePickerModal extends Modal {
	private selected = new Map<string, string>();
	private recursive = false;
	private where: "auto" | "choose" = "auto";
	private listEl!: HTMLElement;
	private timer: number | null = null;
	private submitted = false;

	constructor(
		app: App,
		private api: NotionApi,
		private multi: boolean,
		private done: (ids: string[], recursive: boolean, where: "auto" | "choose") => void,
		private heading?: string,
		/** Offer "same path as in Notion / choose or create a folder" (multi pull). */
		private askWhere = false,
	) {
		super(app);
	}

	onOpen(): void {
		const s = t();
		this.setTitle(this.heading ?? (this.multi ? s.pickTitle : s.pickRoot));
		this.modalEl.addClass("nb-picker-modal");
		const input = this.contentEl.createEl("input", { type: "text", placeholder: s.pickPlaceholder, cls: "nb-search" });
		input.addEventListener("input", () => {
			if (this.timer) window.clearTimeout(this.timer);
			this.timer = window.setTimeout(() => void this.search(input.value), 350);
		});
		this.listEl = this.contentEl.createDiv({ cls: "nb-page-list" });
		if (this.multi) {
			new Setting(this.contentEl).setName(s.pickSubpages).addToggle((tg) => tg.setValue(false).onChange((v) => (this.recursive = v)));
			if (this.askWhere) {
				new Setting(this.contentEl).setName(s.pickWhere).addDropdown((d) =>
					d
						.addOptions({ auto: s.pickWhereAuto, choose: s.pickWhereChoose })
						.setValue("auto")
						.onChange((v) => (this.where = v as "auto" | "choose")),
				);
			}
			const bar = this.contentEl.createDiv({ cls: "nb-buttons" });
			new ButtonComponent(bar).setButtonText(s.pickButton).setCta().onClick(() => {
				this.submitted = true;
				this.close();
				this.done([...this.selected.keys()], this.recursive, this.where);
			});
		}
		void this.search("");
		window.setTimeout(() => input.focus(), 50);
	}

	private async search(q: string): Promise<void> {
		const s = t();
		this.listEl.empty();
		this.listEl.createDiv({ text: s.working, cls: "nb-muted" });
		try {
			const res = await this.api.search(q, "page", undefined, 50);
			this.render(res.results);
		} catch (e) {
			this.listEl.empty();
			this.listEl.createDiv({ text: `${s.connectionFailed}: ${(e as Error).message}`, cls: "nb-error" });
		}
	}

	private render(pages: NotionPage[]): void {
		const s = t();
		this.listEl.empty();
		if (!pages.length) {
			this.listEl.createDiv({ text: s.pickNone, cls: "nb-muted" });
			return;
		}
		for (const p of pages) {
			const id = p.id.replace(/-/g, "");
			const row = this.listEl.createDiv({ cls: "nb-page-row" });
			const title = pageTitle(p) || "Untitled";
			const icon = p.icon?.type === "emoji" ? `${p.icon.emoji} ` : "";
			if (this.multi) {
				const cb = row.createEl("input", { type: "checkbox" });
				cb.checked = this.selected.has(id);
				cb.addEventListener("change", () => (cb.checked ? this.selected.set(id, title) : this.selected.delete(id)));
				row.addEventListener("click", (ev) => {
					if (ev.target !== cb) {
						cb.checked = !cb.checked;
						cb.dispatchEvent(new Event("change"));
					}
				});
			} else {
				row.addEventListener("click", () => {
					this.submitted = true;
					this.close();
					this.done([id], false, "auto");
				});
			}
			const text = row.createDiv({ cls: "nb-page-text" });
			text.createDiv({ text: `${icon}${title}`, cls: "nb-page-title" });
			text.createDiv({ text: new Date(p.last_edited_time).toLocaleString(), cls: "nb-muted" });
		}
	}

	onClose(): void {
		if (!this.submitted && !this.multi) this.done([], false, "auto");
		this.contentEl.empty();
	}
}

// ---------------------------------------------------------------------------
// Folder chooser
// ---------------------------------------------------------------------------

export class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
	constructor(app: App, private done: (f: TFolder) => void) {
		super(app);
	}
	getItems(): TFolder[] {
		return this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder);
	}
	getItemText(f: TFolder): string {
		return f.path || "/";
	}
	onChooseItem(f: TFolder): void {
		this.done(f);
	}
}

// ---------------------------------------------------------------------------
// Log viewer
// ---------------------------------------------------------------------------

export class LogModal extends Modal {
	constructor(app: App, private lines: string[]) {
		super(app);
	}
	onOpen(): void {
		const s = t();
		this.setTitle(s.logTitle);
		const pre = this.contentEl.createEl("pre", { cls: "nb-log nb-log-full", text: this.lines.join("\n") || "—" });
		const bar = this.contentEl.createDiv({ cls: "nb-buttons" });
		new ButtonComponent(bar).setButtonText(s.copy).onClick(() => void navigator.clipboard.writeText(pre.getText()));
		new ButtonComponent(bar).setButtonText(s.close).onClick(() => this.close());
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

// ---------------------------------------------------------------------------
// Where should a new note go in Notion?
// ---------------------------------------------------------------------------

/** Looks up typed Notion paths for the "new location" box (one cached run per dialog). */
export interface NotionPathHelper {
	preview(segments: string[]): Promise<NotionPathPreview>;
	suggest(segments: string[], partial: string): Promise<string[]>;
}

export class TargetModal extends Modal {
	private done = false;
	private remember = false;
	private listEl!: HTMLElement;
	private previewEl!: HTMLElement;
	private chipsEl!: HTMLElement;
	private pathInput!: HTMLInputElement;
	private timer: number | null = null;
	private pathTimer: number | null = null;
	private pathSeq = 0;

	constructor(
		app: App,
		private api: NotionApi,
		private info: { path: string; title: string; autoLabel: string },
		private resolve: (c: TargetChoice) => void,
		private paths?: NotionPathHelper,
	) {
		super(app);
	}

	onOpen(): void {
		const s = t();
		this.modalEl.addClass("nb-picker-modal");
		this.setTitle(s.targetTitle.replace("{title}", this.info.title));
		this.contentEl.createEl("p", { text: s.targetIntro, cls: "nb-muted" });
		const auto = this.contentEl.createDiv({ cls: "nb-page-row nb-auto-row" });
		const autoText = auto.createDiv({ cls: "nb-page-text" });
		autoText.createDiv({ text: s.targetAuto, cls: "nb-page-title" });
		autoText.createDiv({ text: this.info.autoLabel ? this.info.autoLabel.split("/").join(" › ") : s.targetAutoRoot, cls: "nb-muted" });
		auto.addEventListener("click", () => this.finish({ kind: "auto" }));

		if (this.paths) this.renderNewLocation();

		if (this.paths) this.contentEl.createDiv({ text: s.targetExisting, cls: "nb-section-head" });
		const input = this.contentEl.createEl("input", { type: "text", placeholder: s.pickPlaceholder, cls: "nb-search" });
		input.addEventListener("input", () => {
			if (this.timer) window.clearTimeout(this.timer);
			this.timer = window.setTimeout(() => void this.search(input.value), 350);
		});
		this.listEl = this.contentEl.createDiv({ cls: "nb-page-list" });
		new Setting(this.contentEl).setName(s.targetRemember.replace("{folder}", this.info.autoLabel || "/")).addToggle((tg) => tg.setValue(false).onChange((v) => (this.remember = v)));
		void this.search("");
		if (!this.paths) window.setTimeout(() => input.focus(), 50);
	}

	/** "Create a new location": type a Notion path, see what exists, create the rest. */
	private renderNewLocation(): void {
		const s = t();
		const box = this.contentEl.createDiv({ cls: "nb-newloc" });
		box.createDiv({ text: s.targetNewHeading, cls: "nb-section-head" });
		box.createDiv({ text: s.targetNewDesc, cls: "nb-muted" });
		const row = box.createDiv({ cls: "nb-newloc-row" });
		this.pathInput = row.createEl("input", { type: "text", placeholder: s.targetPathPlaceholder, cls: "nb-search nb-path-input" });
		this.pathInput.value = this.info.autoLabel;
		new ButtonComponent(row).setButtonText(s.targetCreate).setCta().onClick(() => this.createAtPath());
		this.previewEl = box.createDiv({ cls: "nb-path-preview" });
		this.chipsEl = box.createDiv({ cls: "nb-chips" });
		this.pathInput.addEventListener("input", () => this.schedulePath());
		this.pathInput.addEventListener("keydown", (ev) => {
			if (ev.key === "Enter") {
				ev.preventDefault();
				this.createAtPath();
			}
		});
		this.schedulePath(0);
		window.setTimeout(() => {
			this.pathInput.focus();
			this.pathInput.setSelectionRange(this.pathInput.value.length, this.pathInput.value.length);
		}, 50);
	}

	private createAtPath(): void {
		const segments = splitNotionPath(this.pathInput.value);
		if (!segments.length) {
			this.previewEl.empty();
			this.previewEl.createDiv({ text: t().targetPathEmpty, cls: "nb-error" });
			return;
		}
		this.finish({ kind: "path", segments, remember: this.remember });
	}

	private schedulePath(delay = 400): void {
		if (this.pathTimer) window.clearTimeout(this.pathTimer);
		this.pathTimer = window.setTimeout(() => void this.updatePath(), delay);
	}

	private async updatePath(): Promise<void> {
		if (!this.paths) return;
		const s = t();
		const seq = ++this.pathSeq;
		const text = this.pathInput.value;
		const segments = splitNotionPath(text);
		// The segment being typed (no trailing "/") is what the suggestions complete.
		const typingLast = !/[/›]\s*$/.test(text) && segments.length > 0;
		const parentSegs = typingLast ? segments.slice(0, -1) : segments;
		const partial = typingLast ? segments[segments.length - 1] : "";
		try {
			const [preview, suggestions] = await Promise.all([this.paths.preview(segments), this.paths.suggest(parentSegs, partial)]);
			if (seq !== this.pathSeq) return;
			this.previewEl.empty();
			const line = this.previewEl.createDiv({ cls: "nb-crumbs" });
			if (preview.base) {
				line.createSpan({ text: preview.base, cls: "nb-crumb nb-crumb-base" });
				line.createSpan({ text: " › ", cls: "nb-muted" });
			}
			for (const part of preview.parts) {
				const c = line.createSpan({ cls: `nb-crumb ${part.id ? "nb-crumb-ok" : "nb-crumb-new"}` });
				c.setText(part.id ? `✓ ${part.title}` : `＋ ${part.title}`);
				if (!part.id) c.createSpan({ text: ` (${s.targetPathNew})`, cls: "nb-muted" });
				line.createSpan({ text: " › ", cls: "nb-muted" });
			}
			line.createSpan({ text: `📄 ${this.info.title}`, cls: "nb-crumb nb-crumb-note" });
			this.chipsEl.empty();
			for (const title of suggestions) {
				if (typingLast && title.toLowerCase() === partial.toLowerCase()) continue;
				const chip = this.chipsEl.createEl("button", { text: title, cls: "nb-chip" });
				chip.addEventListener("click", () => {
					this.pathInput.value = [...parentSegs, title].join("/") + "/";
					this.pathInput.focus();
					this.schedulePath(0);
				});
			}
		} catch (e) {
			if (seq !== this.pathSeq) return;
			this.previewEl.empty();
			this.previewEl.createDiv({ text: (e as Error).message, cls: "nb-error" });
		}
	}

	private async search(q: string): Promise<void> {
		const s = t();
		this.listEl.empty();
		this.listEl.createDiv({ text: s.working, cls: "nb-muted" });
		try {
			const res = await this.api.search(q, "page", undefined, 50);
			this.listEl.empty();
			if (!res.results.length) this.listEl.createDiv({ text: s.pickNone, cls: "nb-muted" });
			for (const p of res.results) {
				const id = p.id.replace(/-/g, "");
				const row = this.listEl.createDiv({ cls: "nb-page-row" });
				const text = row.createDiv({ cls: "nb-page-text" });
				text.createDiv({ text: `${p.icon?.type === "emoji" ? `${p.icon.emoji} ` : ""}${pageTitle(p) || "Untitled"}`, cls: "nb-page-title" });
				const acts = row.createDiv({ cls: "nb-row-actions" });
				new ButtonComponent(acts).setButtonText(s.targetUnder).onClick(() => this.finish({ kind: "under", pageId: id, remember: this.remember }));
				new ButtonComponent(acts).setButtonText(s.targetInto).onClick(() => this.finish({ kind: "link", pageId: id }));
			}
		} catch (e) {
			this.listEl.empty();
			this.listEl.createDiv({ text: `${s.connectionFailed}: ${(e as Error).message}`, cls: "nb-error" });
		}
	}

	private finish(c: TargetChoice): void {
		this.done = true;
		this.resolve(c);
		this.close();
	}

	onClose(): void {
		if (this.timer) window.clearTimeout(this.timer);
		if (this.pathTimer) window.clearTimeout(this.pathTimer);
		if (!this.done) this.resolve({ kind: "cancel" });
		this.contentEl.empty();
	}
}

// ---------------------------------------------------------------------------
// Vault folder chooser that can also create a new path
// ---------------------------------------------------------------------------

interface VaultPathItem {
	path: string;
	create: boolean;
}

/** Normalise a typed vault path: "/a//b/ " → "a/b". */
export function cleanVaultPath(text: string): string {
	return text
		.split(/[\\/]+/)
		.map((x) => x.trim())
		.filter((x) => x && x !== "." && x !== "..")
		.join("/");
}

/** Pick an existing vault folder, or type a new path – missing folders are created on pull. */
export class VaultPathModal extends SuggestModal<VaultPathItem> {
	private chosen = false;

	constructor(app: App, private done: (folder: string | null) => void) {
		super(app);
		this.setPlaceholder(t().vaultPathPlaceholder);
		this.limit = 60;
	}

	getSuggestions(query: string): VaultPathItem[] {
		const q = cleanVaultPath(query);
		const lower = q.toLowerCase();
		const folders = this.app.vault
			.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder)
			.map((f) => (f.isRoot() ? "" : f.path))
			.filter((p) => !p.startsWith(".") && !p.includes("/."));
		folders.sort((a, b) => a.localeCompare(b));
		const words = lower.split(/[\s/]+/).filter(Boolean);
		const matches = folders.filter((p) => words.every((w) => p.toLowerCase().includes(w))).map((path): VaultPathItem => ({ path, create: false }));
		if (!q) return matches;
		if (folders.some((p) => p.toLowerCase() === lower)) {
			// Exact folder first.
			return matches.sort((a, b) => Number(b.path.toLowerCase() === lower) - Number(a.path.toLowerCase() === lower));
		}
		const create: VaultPathItem = { path: q, create: true };
		// Matching folders first (Enter never creates a folder by accident); a brand-new path → "create" first.
		return matches.length ? [...matches, create] : [create];
	}

	renderSuggestion(item: VaultPathItem, el: HTMLElement): void {
		const s = t();
		if (!item.create) {
			el.createDiv({ text: item.path ? `📁 ${item.path}` : `📁 / (${s.targetAutoRoot})` });
			return;
		}
		el.createDiv({ text: `＋ ${s.vaultPathCreate.replace("{path}", item.path)}`, cls: "nb-create-item" });
		const missing = this.missingPart(item.path);
		if (missing) el.createDiv({ text: `${missing} — ${s.vaultPathNewHint}`, cls: "nb-muted" });
	}

	/** The part of the typed path that does not exist yet. */
	private missingPart(path: string): string {
		const parts = path.split("/");
		let i = 0;
		while (i < parts.length && this.app.vault.getAbstractFileByPath(parts.slice(0, i + 1).join("/")) instanceof TFolder) i++;
		return parts.slice(i).join("/");
	}

	onChooseSuggestion(item: VaultPathItem): void {
		this.chosen = true;
		this.done(item.path);
	}

	onClose(): void {
		super.onClose();
		// Obsidian calls onChooseSuggestion right after onClose: wait a tick before treating it as cancel.
		window.setTimeout(() => {
			if (!this.chosen) this.done(null);
		}, 0);
	}
}

// ---------------------------------------------------------------------------
// Merge: blocks changed differently on both sides
// ---------------------------------------------------------------------------

export class RegionsModal extends Modal {
	private choices: RegionChoice[];
	private done = false;

	constructor(app: App, private path: string, private regions: ConflictRegion[], private resolve: (c: RegionChoice[] | null) => void) {
		super(app);
		this.choices = regions.map(() => "both");
	}

	onOpen(): void {
		const s = t();
		this.modalEl.addClass("nb-conflict-modal");
		this.setTitle(s.regionsTitle);
		this.contentEl.createDiv({ text: this.path, cls: "nb-path" });
		this.contentEl.createEl("p", { text: s.regionsIntro, cls: "nb-muted" });
		this.regions.forEach((r, i) => {
			const box = this.contentEl.createDiv({ cls: "nb-region" });
			box.createDiv({ text: `${s.regionLabel} ${i + 1}`, cls: "nb-compare-head" });
			const grid = box.createDiv({ cls: "nb-compare" });
			for (const [label, text] of [[s.obsidianSide, r.local], [s.notionSide, r.remote]] as const) {
				const c = grid.createDiv({ cls: "nb-compare-col" });
				c.createDiv({ text: label, cls: "nb-compare-head" });
				c.createEl("pre", { text: preview(text || "—") });
			}
			new Setting(box).setName(s.regionKeep).addDropdown((d) =>
				d
					.addOptions({ both: s.regionBoth, local: s.obsidianSide, remote: s.notionSide })
					.setValue("both")
					.onChange((v) => (this.choices[i] = v as RegionChoice)),
			);
		});
		const bar = this.contentEl.createDiv({ cls: "nb-buttons" });
		new ButtonComponent(bar).setButtonText(s.merge).setCta().onClick(() => {
			this.done = true;
			this.resolve(this.choices);
			this.close();
		});
		new ButtonComponent(bar).setButtonText(s.cancel).onClick(() => this.close());
	}

	onClose(): void {
		if (!this.done) this.resolve(null);
		this.contentEl.empty();
	}
}
