// Which note belongs to which Notion page, and which folder to which page.
// Kept in the plugin's own data (synced with the plugin settings), so notes
// stay free of extra properties. Renames and deletions are tracked.

export interface LinkData {
	/** pageId → note path */
	pages: Record<string, string>;
	/** folder path → pageId */
	folders: Record<string, string>;
}

export class LinkStore {
	private byPath = new Map<string, string>();

	constructor(private data: LinkData, private persist: () => void) {
		data.pages ??= {};
		data.folders ??= {};
		this.reindex();
	}

	private reindex(): void {
		this.byPath.clear();
		for (const [id, path] of Object.entries(this.data.pages)) this.byPath.set(path, id);
	}

	idForPath(path: string): string | null {
		return this.byPath.get(path) ?? null;
	}

	pathForId(id: string): string | null {
		return this.data.pages[id] ?? null;
	}

	entries(): [string, string][] {
		return Object.entries(this.data.pages);
	}

	/** Link a note to a page (a page belongs to one note and a note to one page). */
	set(id: string, path: string): void {
		const oldPath = this.data.pages[id];
		if (oldPath && oldPath !== path) this.byPath.delete(oldPath);
		const oldId = this.byPath.get(path);
		if (oldId && oldId !== id) delete this.data.pages[oldId];
		this.data.pages[id] = path;
		this.byPath.set(path, id);
		this.persist();
	}

	removeId(id: string): void {
		const p = this.data.pages[id];
		if (p) this.byPath.delete(p);
		delete this.data.pages[id];
		this.persist();
	}

	folders(): Record<string, string> {
		return this.data.folders;
	}

	setFolder(path: string, id: string | null): void {
		if (id) this.data.folders[path] = id;
		else delete this.data.folders[path];
		this.persist();
	}

	folderForPage(id: string): string | null {
		for (const [p, fid] of Object.entries(this.data.folders)) if (fid === id) return p;
		return null;
	}

	/** A file or folder was renamed/moved in the vault. */
	renamed(oldPath: string, newPath: string): void {
		let changed = false;
		for (const [id, p] of Object.entries(this.data.pages)) {
			if (p === oldPath || p.startsWith(`${oldPath}/`)) {
				this.data.pages[id] = newPath + p.slice(oldPath.length);
				changed = true;
			}
		}
		for (const [p, id] of Object.entries(this.data.folders)) {
			if (p === oldPath || p.startsWith(`${oldPath}/`)) {
				delete this.data.folders[p];
				this.data.folders[newPath + p.slice(oldPath.length)] = id;
				changed = true;
			}
		}
		if (changed) {
			this.reindex();
			this.persist();
		}
	}

	/** A file or folder was deleted in the vault (the Notion pages stay). */
	deleted(path: string): void {
		let changed = false;
		for (const [id, p] of Object.entries(this.data.pages)) {
			if (p === path || p.startsWith(`${path}/`)) {
				delete this.data.pages[id];
				changed = true;
			}
		}
		for (const p of Object.keys(this.data.folders)) {
			if (p === path || p.startsWith(`${path}/`)) {
				delete this.data.folders[p];
				changed = true;
			}
		}
		if (changed) {
			this.reindex();
			this.persist();
		}
	}
}
