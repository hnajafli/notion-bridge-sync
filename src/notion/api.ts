// Minimal Notion REST client built on an injected HTTP function (Obsidian's
// requestUrl on desktop & mobile, a fake in tests). Handles rate limits,
// retries and the markdown endpoints.

import { dashId, sleep } from "../core/util";

export interface HttpRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: string | ArrayBuffer;
	contentType?: string;
}
export interface HttpResponse {
	status: number;
	headers: Record<string, string>;
	text: string;
	json: unknown;
	arrayBuffer: ArrayBuffer;
}
export type HttpFn = (req: HttpRequest) => Promise<HttpResponse>;

export class NotionError extends Error {
	constructor(public status: number, public code: string, message: string) {
		super(message);
	}
}

export interface NotionPage {
	object: "page";
	id: string;
	url: string;
	created_time: string;
	last_edited_time: string;
	in_trash?: boolean;
	archived?: boolean;
	parent: { type: string; page_id?: string; database_id?: string; data_source_id?: string; block_id?: string; workspace?: boolean };
	properties: Record<string, NotionProperty>;
	icon?: { type: string; emoji?: string; external?: { url: string }; file?: { url: string } } | null;
	cover?: { type: string; external?: { url: string }; file?: { url: string } } | null;
}

export interface NotionProperty {
	id: string;
	type: string;
	[key: string]: unknown;
}

export interface PageMarkdown {
	id: string;
	markdown: string;
	truncated: boolean;
	unknown_block_ids: string[];
	warnings?: { code: string; message: string }[];
}

export interface ContentUpdate {
	old_str: string;
	new_str: string;
	replace_all_matches?: boolean;
}

export interface NotionBlock {
	id: string;
	type: string;
	has_children: boolean;
	[key: string]: unknown;
}

export interface ApiOptions {
	token: string;
	version: string;
	/** Average requests per second (Notion allows ~3). */
	rps?: number;
	log?: (msg: string) => void;
}

const BASE = "https://api.notion.com/v1";

export class NotionApi {
	private queue: Promise<unknown> = Promise.resolve();
	private lastAt = 0;
	requestCount = 0;

	constructor(private http: HttpFn, private opts: ApiOptions) {}

	setToken(token: string): void {
		this.opts.token = token;
	}

	configure(o: { version?: string; rps?: number }): void {
		if (o.version) this.opts.version = o.version;
		if (o.rps) this.opts.rps = o.rps;
	}

	private async throttle(): Promise<void> {
		const gap = 1000 / (this.opts.rps ?? 2.8);
		const wait = this.lastAt + gap - Date.now();
		if (wait > 0) await sleep(wait);
		this.lastAt = Date.now();
	}

	/** Serialise requests so the per-connection rate limit is respected. */
	private schedule<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => undefined);
		return run;
	}

	async request<T = unknown>(method: string, path: string, body?: unknown, attempt = 0): Promise<T> {
		return this.schedule(async () => {
			let tries = attempt;
			for (;;) {
				await this.throttle();
				this.requestCount++;
				let res: HttpResponse;
				try {
					res = await this.http({
						url: path.startsWith("http") ? path : `${BASE}${path}`,
						method,
						headers: {
							Authorization: `Bearer ${this.opts.token}`,
							"Notion-Version": this.opts.version,
							...(body !== undefined ? { "Content-Type": "application/json" } : {}),
						},
						body: body !== undefined ? JSON.stringify(body) : undefined,
						contentType: body !== undefined ? "application/json" : undefined,
					});
				} catch (e) {
					if (tries++ < 4) {
						await sleep(1000 * 2 ** tries);
						continue;
					}
					throw new NotionError(0, "network_error", `Network error: ${(e as Error).message}`);
				}
				if (res.status === 429 || res.status >= 500) {
					if (tries++ < 6) {
						const ra = parseFloat(res.headers["retry-after"] ?? res.headers["Retry-After"] ?? "");
						const delay = !isNaN(ra) ? ra * 1000 : Math.min(30000, 1000 * 2 ** tries);
						this.opts.log?.(`Notion ${res.status}, retrying in ${Math.round(delay / 1000)}s`);
						await sleep(delay);
						continue;
					}
				}
				if (res.status >= 400) {
					const j = (safeJson(res) ?? {}) as { code?: string; message?: string };
					throw new NotionError(res.status, j.code ?? "http_error", j.message ?? `HTTP ${res.status}`);
				}
				return (safeJson(res) ?? {}) as T;
			}
		});
	}

	// ---------------------------------------------------------------- users
	me(): Promise<{ id: string; name?: string; bot?: { workspace_name?: string } }> {
		return this.request("GET", "/users/me");
	}

	// ---------------------------------------------------------------- pages
	getPage(id: string): Promise<NotionPage> {
		return this.request("GET", `/pages/${dashId(id)}`);
	}

	async getMarkdown(id: string): Promise<PageMarkdown> {
		return this.request("GET", `/pages/${dashId(id)}/markdown?markdown_version=v2`);
	}

	async createPage(parent: { page_id?: string; data_source_id?: string }, title: string, markdown: string, titleProp = "title", extra: Record<string, unknown> = {}): Promise<NotionPage> {
		const body: Record<string, unknown> = {
			parent: parent.page_id ? { type: "page_id", page_id: dashId(parent.page_id) } : { type: "data_source_id", data_source_id: dashId(parent.data_source_id!) },
			properties: { [titleProp]: { title: [{ type: "text", text: { content: title } }] } },
			...extra,
		};
		// Notion rejects markdown_version without markdown (empty notes, folder pages).
		if (markdown.trim()) {
			body.markdown = markdown;
			body.markdown_version = "v2";
		}
		return this.request("POST", "/pages", body);
	}

	updatePage(id: string, patch: Record<string, unknown>): Promise<NotionPage> {
		return this.request("PATCH", `/pages/${dashId(id)}`, patch);
	}

	async updateMarkdown(id: string, updates: ContentUpdate[]): Promise<PageMarkdown> {
		const res = await this.request<PageMarkdown | { object: string; id: string }>("PATCH", `/pages/${dashId(id)}/markdown`, {
			type: "update_content",
			update_content: { content_updates: updates, allow_deleting_content: false },
			markdown_version: "v2",
			allow_async: false,
		});
		return res as PageMarkdown;
	}

	async replaceMarkdown(id: string, markdown: string): Promise<PageMarkdown> {
		return this.request("PATCH", `/pages/${dashId(id)}/markdown`, {
			type: "replace_content",
			replace_content: { new_str: markdown, allow_deleting_content: false },
			markdown_version: "v2",
			allow_async: false,
		});
	}

	archivePage(id: string): Promise<NotionPage> {
		return this.request("PATCH", `/pages/${dashId(id)}`, { in_trash: true });
	}

	// ---------------------------------------------------------------- search
	async search(query: string, filter: "page" | "data_source" | null, cursor?: string, pageSize = 100): Promise<{ results: (NotionPage & Record<string, unknown>)[]; next_cursor: string | null; has_more: boolean }> {
		const body: Record<string, unknown> = { page_size: pageSize };
		if (query) body.query = query;
		if (filter) body.filter = { property: "object", value: filter };
		if (cursor) body.start_cursor = cursor;
		return this.request("POST", "/search", body);
	}

	async searchAll(filter: "page" | "data_source", onProgress?: (n: number) => void): Promise<NotionPage[]> {
		const out: NotionPage[] = [];
		let cursor: string | undefined;
		do {
			const res = await this.search("", filter, cursor);
			out.push(...res.results);
			onProgress?.(out.length);
			cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
		} while (cursor);
		return out;
	}

	getDataSource(id: string): Promise<{ id: string; title?: { plain_text: string }[]; parent?: { type: string; database_id?: string; page_id?: string }; database_parent?: { type: string; page_id?: string; workspace?: boolean }; properties: Record<string, { type: string; name: string }> }> {
		return this.request("GET", `/data_sources/${dashId(id)}`);
	}

	getDatabase(id: string): Promise<{ id: string; title?: { plain_text: string }[]; parent?: { type: string; page_id?: string; workspace?: boolean }; data_sources?: { id: string; name: string }[] }> {
		return this.request("GET", `/databases/${dashId(id)}`);
	}

	async queryDataSource(id: string): Promise<NotionPage[]> {
		const out: NotionPage[] = [];
		let cursor: string | undefined;
		do {
			const res = await this.request<{ results: NotionPage[]; has_more: boolean; next_cursor: string | null }>("POST", `/data_sources/${dashId(id)}/query`, {
				page_size: 100,
				...(cursor ? { start_cursor: cursor } : {}),
			});
			out.push(...res.results.filter((r) => r.object === "page"));
			cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
		} while (cursor);
		return out;
	}

	// ---------------------------------------------------------------- blocks
	async listChildren(blockId: string): Promise<NotionBlock[]> {
		const out: NotionBlock[] = [];
		let cursor: string | undefined;
		do {
			const res = await this.request<{ results: NotionBlock[]; has_more: boolean; next_cursor: string | null }>(
				"GET",
				`/blocks/${dashId(blockId)}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`,
			);
			out.push(...res.results);
			cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
		} while (cursor);
		return out;
	}

	appendAfter(parentId: string, afterBlockId: string, children: unknown[]): Promise<{ results: NotionBlock[] }> {
		return this.request("PATCH", `/blocks/${dashId(parentId)}/children`, {
			children,
			position: { type: "after_block", after_block: { id: afterBlockId } },
		});
	}

	setParagraphText(id: string, text: string): Promise<unknown> {
		return this.request("PATCH", `/blocks/${dashId(id)}`, { paragraph: { rich_text: [{ type: "text", text: { content: text } }] } });
	}

	deleteBlock(id: string): Promise<unknown> {
		return this.request("DELETE", `/blocks/${dashId(id)}`);
	}

	// ---------------------------------------------------------------- files
	async uploadFile(name: string, contentType: string, data: ArrayBuffer): Promise<string> {
		const created = await this.request<{ id: string; upload_url?: string }>("POST", "/file_uploads", {
			mode: "single_part",
			filename: name,
			content_type: contentType,
		});
		const boundary = `----NotionBridge${Math.random().toString(16).slice(2)}`;
		const body = buildMultipart(boundary, name, contentType, data);
		await this.schedule(async () => {
			let tries = 0;
			for (;;) {
				await this.throttle();
				this.requestCount++;
				const res = await this.http({
					url: created.upload_url ?? `${BASE}/file_uploads/${created.id}/send`,
					method: "POST",
					headers: {
						Authorization: `Bearer ${this.opts.token}`,
						"Notion-Version": this.opts.version,
						"Content-Type": `multipart/form-data; boundary=${boundary}`,
					},
					body,
					contentType: `multipart/form-data; boundary=${boundary}`,
				});
				if ((res.status === 429 || res.status >= 500) && tries++ < 5) {
					await sleep(1000 * 2 ** tries);
					continue;
				}
				if (res.status >= 400) {
					const j = (safeJson(res) ?? {}) as { code?: string; message?: string };
					throw new NotionError(res.status, j.code ?? "upload_failed", j.message ?? `Upload failed (${res.status})`);
				}
				return;
			}
		});
		return created.id;
	}

	/** Download a (pre-signed) file URL. Not rate-limited by Notion. */
	async download(url: string): Promise<{ data: ArrayBuffer; contentType: string }> {
		const res = await this.http({ url, method: "GET", headers: {} });
		if (res.status >= 400) throw new NotionError(res.status, "download_failed", `Download failed (${res.status})`);
		return { data: res.arrayBuffer, contentType: res.headers["content-type"] ?? res.headers["Content-Type"] ?? "" };
	}
}

function safeJson(res: HttpResponse): unknown {
	try {
		if (res.json !== undefined && res.json !== null) return res.json;
	} catch {
		/* fallthrough */
	}
	try {
		return JSON.parse(res.text);
	} catch {
		return null;
	}
}

function buildMultipart(boundary: string, filename: string, contentType: string, data: ArrayBuffer): ArrayBuffer {
	const enc = new TextEncoder();
	const safeName = filename.replace(/"/g, "'");
	const head = enc.encode(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${contentType}\r\n\r\n`,
	);
	const tail = enc.encode(`\r\n--${boundary}--\r\n`);
	const out = new Uint8Array(head.length + data.byteLength + tail.length);
	out.set(head, 0);
	out.set(new Uint8Array(data), head.length);
	out.set(tail, head.length + data.byteLength);
	return out.buffer;
}

export function pageTitle(page: NotionPage): string {
	for (const p of Object.values(page.properties ?? {})) {
		if (p.type === "title") {
			const arr = (p as unknown as { title: { plain_text: string }[] }).title ?? [];
			return arr.map((t) => t.plain_text).join("");
		}
	}
	return "";
}

export function titlePropName(page: NotionPage): string {
	for (const [k, p] of Object.entries(page.properties ?? {})) if (p.type === "title") return k;
	return "title";
}

export const MIME: Record<string, string> = {
	png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
	bmp: "image/bmp", avif: "image/avif", heic: "image/heic", tif: "image/tiff", tiff: "image/tiff", ico: "image/x-icon",
	pdf: "application/pdf", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska",
	mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac", aac: "audio/aac",
	txt: "text/plain", csv: "text/csv", json: "application/json", zip: "application/zip",
	doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function extFromMime(mime: string): string {
	const m = mime.split(";")[0].trim().toLowerCase();
	for (const [ext, t] of Object.entries(MIME)) if (t === m) return ext === "jpeg" ? "jpg" : ext;
	return "";
}
