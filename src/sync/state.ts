// Persistent sync state. One small JSON document per linked page plus a folder map.

export interface Segment {
	/** Exact Obsidian source of the block. */
	o: string;
	/** Notion top-level chunks (as returned by the API) that represent the block. */
	n: string[];
}

export interface PageState {
	pageId: string;
	path: string;
	/** Hash of the note body (without front matter) at the last sync. */
	obsHash: string;
	/** Hash of the Notion markdown (signed URLs stripped) at the last sync. */
	notionHash: string;
	/** Notion last_edited_time at the last sync. */
	notionEdited: string;
	/** Notion page title at the last sync (tells a rename in Notion from one in Obsidian). */
	title?: string;
	/** Hash of synced database properties at the last sync. */
	propsHash?: string;
	syncedAt: number;
	segments: Segment[];
	/** Stable Notion file URL → vault path of the downloaded copy. */
	assets: Record<string, string>;
}

export interface StateStorage {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<void>;
	remove(key: string): Promise<void>;
}

export class SyncState {
	private cache = new Map<string, PageState | null>();
	private folders: Record<string, string> | null = null;

	constructor(private storage: StateStorage) {}

	async page(pageId: string): Promise<PageState | null> {
		if (this.cache.has(pageId)) return this.cache.get(pageId) ?? null;
		const raw = await this.storage.get(`pages/${pageId}`);
		let st: PageState | null = null;
		if (raw) {
			try {
				st = JSON.parse(raw) as PageState;
				st.assets ??= {};
				st.segments ??= [];
			} catch {
				st = null;
			}
		}
		this.cache.set(pageId, st);
		return st;
	}

	async savePage(st: PageState): Promise<void> {
		this.cache.set(st.pageId, st);
		await this.storage.set(`pages/${st.pageId}`, JSON.stringify(st));
	}

	async removePage(pageId: string): Promise<void> {
		this.cache.set(pageId, null);
		await this.storage.remove(`pages/${pageId}`);
	}

	async folderMap(): Promise<Record<string, string>> {
		if (this.folders) return this.folders;
		const raw = await this.storage.get("folders");
		try {
			this.folders = raw ? (JSON.parse(raw) as Record<string, string>) : {};
		} catch {
			this.folders = {};
		}
		return this.folders;
	}

	async setFolder(path: string, pageId: string | null): Promise<void> {
		const map = await this.folderMap();
		if (pageId) map[path] = pageId;
		else delete map[path];
		await this.storage.set("folders", JSON.stringify(map));
	}

	async folderForPage(pageId: string): Promise<string | null> {
		const map = await this.folderMap();
		for (const [p, id] of Object.entries(map)) if (id === pageId) return p;
		return null;
	}

	clearCache(): void {
		this.cache.clear();
		this.folders = null;
	}
}
