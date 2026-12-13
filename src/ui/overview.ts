// Side panel: what is only in Obsidian, only in Notion, and the state of linked notes.

import { ButtonComponent, ItemView, WorkspaceLeaf } from "obsidian";
import { t } from "../i18n";
import { pageTitle } from "../notion/api";
import type { Overview, OverviewLinked } from "../sync/engine";
import type NotionBridgePlugin from "../main";

export const OVERVIEW_VIEW = "notion-bridge-overview";

export class OverviewView extends ItemView {
	private data: Overview | null = null;
	private filter = "";
	private selLocal = new Set<string>();
	private selNotion = new Set<string>();
	private selLinked = new Set<string>();
	private loading = false;
	private error = "";

	constructor(leaf: WorkspaceLeaf, private plugin: NotionBridgePlugin) {
		super(leaf);
	}

	getViewType(): string {
		return OVERVIEW_VIEW;
	}
	getDisplayText(): string {
		return t().ovTitle;
	}
	getIcon(): string {
		return "arrow-left-right";
	}

	async onOpen(): Promise<void> {
		this.render();
		await this.refresh();
	}

	async refresh(): Promise<void> {
		if (this.loading) return;
		if (!this.plugin.hasToken()) {
			this.error = t().noToken;
			this.render();
			return;
		}
		this.loading = true;
		this.error = "";
		this.render();
		try {
			this.data = await this.plugin.engine.overview();
			const keep = <T>(set: Set<T>, valid: Set<T>) => [...set].forEach((x) => !valid.has(x) && set.delete(x));
			keep(this.selLocal, new Set(this.data.localOnly));
			keep(this.selNotion, new Set(this.data.notionOnly.map((p) => p.id)));
			keep(this.selLinked, new Set(this.data.linked.map((l) => l.path)));
		} catch (e) {
			this.error = (e as Error).message;
		}
		this.loading = false;
		this.render();
	}

	private render(): void {
		const s = t();
		const el = this.contentEl;
		el.empty();
		el.addClass("nb-overview");
		const head = el.createDiv({ cls: "nb-ov-head" });
		new ButtonComponent(head).setIcon("refresh-ccw").setTooltip(s.ovRefresh).onClick(() => void this.refresh());
		new ButtonComponent(head).setButtonText(s.ovAutoMatch).setTooltip(s.cmdLinkExisting).onClick(async () => {
			await this.plugin.linkExisting();
			await this.refresh();
		});
		const search = head.createEl("input", { type: "search", placeholder: s.ovFilter, cls: "nb-search" });
		search.value = this.filter;
		search.addEventListener("input", () => {
			this.filter = search.value.toLowerCase();
			this.renderLists(lists);
		});
		if (this.loading) el.createDiv({ text: s.working, cls: "nb-muted" });
		if (this.error) el.createDiv({ text: this.error, cls: "nb-error" });
		const lists = el.createDiv();
		this.renderLists(lists);
	}

	private match(text: string): boolean {
		return !this.filter || text.toLowerCase().includes(this.filter);
	}

	private renderLists(root: HTMLElement): void {
		root.empty();
		if (!this.data) return;
		const s = t();
		const d = this.data;

		// ---- linked
		const linked = d.linked.filter((l) => this.match(l.path)).sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
		const changed = linked.filter((l) => rank(l) < 4).length;
		this.section(root, `${s.ovLinked} (${d.linked.length}${changed ? ` · ${changed} ${s.ovChanged}` : ""})`, changed > 0, (body) => {
			this.selectAll(body, linked.map((l) => l.path), this.selLinked);
			for (const l of linked) {
				const row = this.row(body, this.selLinked, l.path, l.path.replace(/\.md$/, ""), statusText(l));
				row.addClass(`nb-st-${rank(l)}`);
			}
			this.actions(body, [
				[s.ovSync, () => this.plugin.syncPaths([...this.selLinked])],
				[s.menuPush, () => this.plugin.pushPaths([...this.selLinked])],
				[s.menuPull, () => this.plugin.pullPaths([...this.selLinked])],
			]);
		});

		// ---- only in Obsidian
		const local = d.localOnly.filter((p) => this.match(p)).sort();
		this.section(root, `${s.ovLocalOnly} (${d.localOnly.length})`, false, (body) => {
			this.selectAll(body, local, this.selLocal);
			for (const p of local.slice(0, 1000)) this.row(body, this.selLocal, p, p.replace(/\.md$/, ""), "");
			if (local.length > 1000) body.createDiv({ text: `… +${local.length - 1000}`, cls: "nb-muted" });
			this.actions(body, [
				[s.ovPushAuto, () => this.plugin.pushPaths([...this.selLocal], { kind: "auto" })],
				[s.ovPushChoose, () => this.plugin.pushPathsChoosing([...this.selLocal])],
			]);
		});

		// ---- only in Notion
		const notion = d.notionOnly.filter((p) => this.match(pageTitle(p))).sort((a, b) => pageTitle(a).localeCompare(pageTitle(b)));
		this.section(root, `${s.ovNotionOnly} (${d.notionOnly.length})`, false, (body) => {
			this.selectAll(body, notion.map((p) => p.id), this.selNotion);
			for (const p of notion.slice(0, 1000)) this.row(body, this.selNotion, p.id, pageTitle(p) || "Untitled", new Date(p.last_edited_time).toLocaleDateString());
			this.actions(body, [
				[s.ovPullAuto, () => this.plugin.pullIds([...this.selNotion])],
				[s.ovPullChoose, () => this.plugin.pullIdsIntoFolder([...this.selNotion])],
			]);
		});
	}

	private section(root: HTMLElement, title: string, open: boolean, fill: (body: HTMLElement) => void): void {
		const det = root.createEl("details", { cls: "nb-ov-section" });
		det.open = open;
		det.createEl("summary", { text: title });
		fill(det.createDiv({ cls: "nb-ov-body" }));
	}

	private selectAll(body: HTMLElement, keys: string[], sel: Set<string>): void {
		if (!keys.length) {
			body.createDiv({ text: "—", cls: "nb-muted" });
			return;
		}
		const row = body.createDiv({ cls: "nb-ov-row nb-ov-all" });
		const cb = row.createEl("input", { type: "checkbox" });
		cb.checked = keys.every((k) => sel.has(k));
		row.createSpan({ text: t().ovSelectAll });
		cb.addEventListener("change", () => {
			keys.forEach((k) => (cb.checked ? sel.add(k) : sel.delete(k)));
			body.querySelectorAll<HTMLInputElement>("input[data-k]").forEach((x) => (x.checked = cb.checked));
		});
	}

	private row(body: HTMLElement, sel: Set<string>, key: string, label: string, note: string): HTMLElement {
		const row = body.createDiv({ cls: "nb-ov-row" });
		const cb = row.createEl("input", { type: "checkbox" });
		cb.dataset.k = key;
		cb.checked = sel.has(key);
		cb.addEventListener("change", () => (cb.checked ? sel.add(key) : sel.delete(key)));
		const text = row.createDiv({ cls: "nb-ov-text" });
		text.createDiv({ text: label, cls: "nb-ov-label" });
		if (note) text.createDiv({ text: note, cls: "nb-muted" });
		row.addEventListener("click", (ev) => {
			if (ev.target === cb) return;
			cb.checked = !cb.checked;
			cb.dispatchEvent(new Event("change"));
		});
		return row;
	}

	private actions(body: HTMLElement, list: [string, () => Promise<void> | void][]): void {
		const bar = body.createDiv({ cls: "nb-buttons nb-ov-actions" });
		for (const [label, fn] of list) {
			new ButtonComponent(bar).setButtonText(label).onClick(async () => {
				await fn();
				await this.refresh();
			});
		}
	}
}

function rank(l: OverviewLinked): number {
	if (l.missing) return 0;
	if (l.local && l.remote) return 1;
	if (l.remote) return 2;
	if (l.local) return 3;
	if (l.local === null || l.remote === null) return 4;
	return 5;
}

function statusText(l: OverviewLinked): string {
	const s = t();
	switch (rank(l)) {
		case 0:
			return `✗ ${s.statusLabel.missing}`;
		case 1:
			return `⚠ ${s.statusLabel.both}`;
		case 2:
			return `◑ ${s.statusLabel.remote}`;
		case 3:
			return `◐ ${s.statusLabel.local}`;
		case 4:
			return `? ${s.statusLabel.unknown}`;
		default:
			return `● ${s.statusLabel.synced}`;
	}
}
