// Adapters that connect the platform-independent engine to Obsidian.

import { App, normalizePath, requestUrl, TFile, TFolder } from "obsidian";
import type { HttpFn } from "./notion/api";
import type { VaultPort } from "./sync/engine";
import type { StateStorage } from "./sync/state";

export const obsidianHttp: HttpFn = async (req) => {
	const res = await requestUrl({
		url: req.url,
		method: req.method,
		headers: req.headers,
		body: req.body,
		contentType: req.contentType,
		throw: false,
	});
	let json: unknown = null;
	try {
		json = res.json;
	} catch {
		json = null;
	}
	let text = "";
	try {
		text = res.text;
	} catch {
		text = "";
	}
	return { status: res.status, headers: res.headers ?? {}, text, json, arrayBuffer: res.arrayBuffer };
};

async function ensureFolder(app: App, folder: string): Promise<void> {
	if (!folder || folder === "/") return;
	const existing = app.vault.getAbstractFileByPath(folder);
	if (existing instanceof TFolder) return;
	const parts = folder.split("/");
	let cur = "";
	for (const p of parts) {
		cur = cur ? `${cur}/${p}` : p;
		if (!app.vault.getAbstractFileByPath(cur)) {
			try {
				await app.vault.createFolder(cur);
			} catch {
				/* created concurrently */
			}
		}
	}
}

export class ObsidianVault implements VaultPort {
	/** Front matter written moments ago (the metadata cache updates asynchronously). */
	private recent = new Map<string, Record<string, unknown>>();

	constructor(private app: App, private backupDir: () => string) {}

	/** Drop cached front matter once Obsidian has re-indexed the file. */
	forget(path: string): void {
		this.recent.delete(path);
	}

	private file(path: string): TFile {
		const f = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!(f instanceof TFile)) throw new Error(`File not found: ${path}`);
		return f;
	}

	async read(path: string): Promise<string> {
		return this.app.vault.read(this.file(path));
	}

	async write(path: string, data: string): Promise<void> {
		const p = normalizePath(path);
		const f = this.app.vault.getAbstractFileByPath(p);
		if (f instanceof TFile) await this.app.vault.modify(f, data);
		else {
			await ensureFolder(this.app, p.split("/").slice(0, -1).join("/"));
			await this.app.vault.create(p, data);
		}
		this.recent.delete(p);
	}

	async exists(path: string): Promise<boolean> {
		return !!this.app.vault.getAbstractFileByPath(normalizePath(path));
	}

	async rename(from: string, to: string): Promise<void> {
		await ensureFolder(this.app, to.split("/").slice(0, -1).join("/"));
		await this.app.fileManager.renameFile(this.file(from), normalizePath(to));
	}

	listMarkdown(): string[] {
		return this.app.vault.getMarkdownFiles().map((f) => f.path);
	}

	frontmatter(path: string): Record<string, unknown> | null {
		const recent = this.recent.get(path);
		if (recent) return recent;
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) return null;
		return (this.app.metadataCache.getFileCache(f)?.frontmatter) ?? null;
	}

	async updateFrontmatter(path: string, fn: (fm: Record<string, unknown>) => void): Promise<void> {
		const f = this.file(path);
		let snapshot: Record<string, unknown> = {};
		await this.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
			fn(fm);
			snapshot = { ...fm };
		});
		this.recent.set(path, snapshot);
	}

	resolveLinkpath(link: string, sourcePath: string): string | null {
		const clean = link.replace(/\.md$/i, "");
		const f = this.app.metadataCache.getFirstLinkpathDest(clean, sourcePath) ?? this.app.metadataCache.getFirstLinkpathDest(link, sourcePath);
		return f ? f.path : null;
	}

	async readBinary(path: string): Promise<ArrayBuffer> {
		return this.app.vault.readBinary(this.file(path));
	}

	async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
		const p = normalizePath(path);
		const f = this.app.vault.getAbstractFileByPath(p);
		if (f instanceof TFile) await this.app.vault.modifyBinary(f, data);
		else {
			await ensureFolder(this.app, p.split("/").slice(0, -1).join("/"));
			await this.app.vault.createBinary(p, data);
		}
	}

	async attachmentPathFor(fileName: string, notePath: string): Promise<string> {
		// Uses the user's "Default location for new attachments" setting.
		const fm = this.app.fileManager as unknown as { getAvailablePathForAttachment(name: string, source: string): Promise<string> };
		const p = await fm.getAvailablePathForAttachment(fileName, notePath);
		await ensureFolder(this.app, p.split("/").slice(0, -1).join("/"));
		return p;
	}

	embedFor(targetPath: string, notePath: string, caption?: string): string {
		const f = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(f instanceof TFile)) return `![[${targetPath}${caption ? `|${caption}` : ""}]]`;
		const link = this.app.fileManager.generateMarkdownLink(f, notePath, undefined, caption ? caption.replace(/[|\]]/g, " ") : undefined);
		return link.startsWith("!") ? link : `!${link}`;
	}

	linkFor(targetPath: string, notePath: string, alias?: string): string {
		const f = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(f instanceof TFile)) return `[[${targetPath.replace(/\.md$/, "")}${alias ? `|${alias}` : ""}]]`;
		return this.app.fileManager.generateMarkdownLink(f, notePath, undefined, alias);
	}

	stat(path: string): { ctime: number; mtime: number } | null {
		const f = this.app.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? { ctime: f.stat.ctime, mtime: f.stat.mtime } : null;
	}

	isOpen(path: string): boolean {
		let open = false;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view as { file?: TFile | null };
			if (v?.file?.path === path) open = true;
		});
		return open;
	}

	async backup(path: string, content: string, reason: string): Promise<void> {
		try {
			const day = new Date().toISOString().slice(0, 10);
			const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
			const target = normalizePath(`${this.backupDir()}/${day}/${path.replace(/\.md$/, "")}.${stamp}.${reason}.md`);
			const adapter = this.app.vault.adapter;
			const dir = target.split("/").slice(0, -1).join("/");
			if (!(await adapter.exists(dir))) await mkdirp(adapter, dir);
			await adapter.write(target, content);
		} catch (e) {
			console.warn("Notion Bridge: backup failed", e);
		}
	}
}

async function mkdirp(adapter: App["vault"]["adapter"], dir: string): Promise<void> {
	const parts = dir.split("/");
	let cur = "";
	for (const p of parts) {
		cur = cur ? `${cur}/${p}` : p;
		if (!(await adapter.exists(cur))) await adapter.mkdir(cur);
	}
}

/** JSON state files kept with the adapter (works for hidden plugin folders too). */
export class AdapterStorage implements StateStorage {
	constructor(private app: App, private dir: () => string) {}

	private path(key: string): string {
		return normalizePath(`${this.dir()}/${key}.json`);
	}

	async get(key: string): Promise<string | null> {
		const p = this.path(key);
		if (!(await this.app.vault.adapter.exists(p))) return null;
		return this.app.vault.adapter.read(p);
	}

	async set(key: string, value: string): Promise<void> {
		const p = this.path(key);
		const dir = p.split("/").slice(0, -1).join("/");
		if (!(await this.app.vault.adapter.exists(dir))) await mkdirp(this.app.vault.adapter, dir);
		await this.app.vault.adapter.write(p, value);
	}

	async remove(key: string): Promise<void> {
		const p = this.path(key);
		if (await this.app.vault.adapter.exists(p)) await this.app.vault.adapter.remove(p);
	}
}

/** Delete backup day-folders older than `days`. */
export async function pruneBackups(app: App, dir: string, days: number): Promise<void> {
	try {
		if (!(await app.vault.adapter.exists(dir))) return;
		const list = await app.vault.adapter.list(dir);
		const cutoff = Date.now() - days * 86400000;
		for (const folder of list.folders) {
			const name = folder.split("/").pop() ?? "";
			const t = Date.parse(name);
			if (!isNaN(t) && t < cutoff) await app.vault.adapter.rmdir(folder, true);
		}
	} catch (e) {
		console.warn("Notion Bridge: pruning backups failed", e);
	}
}
