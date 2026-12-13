// Block tree shared by the Obsidian and Notion-flavoured Markdown parsers.

export interface CalloutHeader {
	/** Raw type as written, e.g. "note", "Mənası", "quote". */
	type: string;
	/** Metadata after "|" (e.g. "bg-red|fg-green" or "purple"). */
	meta: string;
	fold: "" | "+" | "-";
	title: string;
}

export interface BaseBlock {
	/** Exact source text of the block (used for lossless round-trips). */
	raw: string;
	/** First and last source line (relative to the parsed text). */
	ls?: number;
	le?: number;
}

export interface HeadingBlock extends BaseBlock { type: "heading"; level: number; text: string; color?: string }
export interface ParagraphBlock extends BaseBlock { type: "paragraph"; text: string; color?: string }
export interface HrBlock extends BaseBlock { type: "hr" }
export interface CodeBlock extends BaseBlock { type: "code"; info: string; body: string }
export interface MathBlock extends BaseBlock { type: "math"; body: string }
export interface TableBlock extends BaseBlock {
	type: "table";
	rows: string[][];
	/** Per-cell colour attribute (Notion) – same shape as rows. */
	cellColors?: (string | undefined)[][];
	rowColors?: (string | undefined)[];
	colColors?: (string | undefined)[];
	colWidths?: (number | undefined)[];
	header: boolean;
	headerColumn?: boolean;
	align: (string | null)[];
	/** True when parsed from an HTML <table>. */
	html?: boolean;
}
export interface QuoteBlock extends BaseBlock { type: "quote"; callout: CalloutHeader | null; children: BaseBlockUnion[] }
export interface ListItem { task: string | null; children: BaseBlockUnion[]; color?: string }
export interface ListBlock extends BaseBlock { type: "list"; ordered: boolean; start: number; items: ListItem[]; olType?: string }
export interface CommentBlock extends BaseBlock { type: "comment"; body: string }
export interface HtmlBlock extends BaseBlock { type: "html" }
export interface FootDefBlock extends BaseBlock { type: "footdef"; id: string; text: string }
export interface ColumnsBlock extends BaseBlock {
	type: "columns";
	columns: { ratio?: number; opts: string; children: BaseBlockUnion[] }[];
	opts: string;
}
/** Notion XML tag block (<callout>, <toggle>, <page>, <image> …). */
export interface TagBlock extends BaseBlock {
	type: "tag";
	name: string;
	attrs: Record<string, string>;
	/** Text right after the opening tag (title / caption / label). */
	title: string;
	children: BaseBlockUnion[];
	selfClosing: boolean;
	/** Raw inner text (used for <table> and raw passthrough). */
	inner: string;
}

export type BaseBlockUnion =
	| HeadingBlock
	| ParagraphBlock
	| HrBlock
	| CodeBlock
	| MathBlock
	| TableBlock
	| QuoteBlock
	| ListBlock
	| CommentBlock
	| HtmlBlock
	| FootDefBlock
	| ColumnsBlock
	| TagBlock;

export type Block = BaseBlockUnion;
