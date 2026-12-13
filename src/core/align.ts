// Sequence alignment helpers used to keep unchanged blocks byte-identical on both sides.

import { toNotionLang } from "./colors";
import { stableUrl } from "./util";

/** Longest common subsequence over keys. Returns matched index pairs (ascending). */
export function lcsPairs(a: string[], b: string[]): [number, number][] {
	const n = a.length, m = b.length;
	if (!n || !m) return [];
	// Trim common prefix / suffix first – the usual case for small edits.
	let start = 0;
	while (start < n && start < m && a[start] === b[start]) start++;
	let endA = n - 1, endB = m - 1;
	while (endA >= start && endB >= start && a[endA] === b[endB]) {
		endA--;
		endB--;
	}
	const pairs: [number, number][] = [];
	for (let i = 0; i < start; i++) pairs.push([i, i]);
	const midA = a.slice(start, endA + 1), midB = b.slice(start, endB + 1);
	const p = midA.length, q = midB.length;
	if (p && q) {
		if (p * q <= 4_000_000) {
			const dp = new Uint32Array((p + 1) * (q + 1));
			for (let i = p - 1; i >= 0; i--) {
				for (let j = q - 1; j >= 0; j--) {
					dp[i * (q + 1) + j] = midA[i] === midB[j]
						? dp[(i + 1) * (q + 1) + j + 1] + 1
						: Math.max(dp[(i + 1) * (q + 1) + j], dp[i * (q + 1) + j + 1]);
				}
			}
			let i = 0, j = 0;
			while (i < p && j < q) {
				if (midA[i] === midB[j]) {
					pairs.push([start + i, start + j]);
					i++;
					j++;
				} else if (dp[(i + 1) * (q + 1) + j] >= dp[i * (q + 1) + j + 1]) i++;
				else j++;
			}
		} else {
			// Very large documents: greedy unique-key matching in order.
			const pos = new Map<string, number[]>();
			midB.forEach((k, j) => {
				const l = pos.get(k) ?? [];
				l.push(j);
				pos.set(k, l);
			});
			let last = -1;
			midA.forEach((k, i) => {
				const l = pos.get(k);
				if (!l) return;
				const j = l.find((x) => x > last);
				if (j !== undefined) {
					pairs.push([start + i, start + j]);
					last = j;
				}
			});
		}
	}
	for (let k = 0; k < n - 1 - endA; k++) pairs.push([endA + 1 + k, endB + 1 + k]);
	return pairs;
}

/** Key for exact comparison of Notion chunks (ignores signed-URL noise and trailing spaces). */
export function notionKey(chunk: string): string {
	return chunk
		.replace(/(https?:\/\/[^\s"')<>]+)/g, (u) => stableUrl(u))
		.replace(/[ \t]+$/gm, "")
		.trim();
}

/** Key for exact comparison of Obsidian blocks. */
export function obsidianKey(chunk: string): string {
	return chunk.replace(/\r/g, "").replace(/[ \t]+$/gm, "").trim();
}

/**
 * Whitespace-insensitive key for Obsidian text that still sees formatting
 * changes. Used to recognise a block that is the "same" on both sides even
 * when it was written by a different tool (Importer, hand edits, padding).
 */
export function looseKey(obsText: string): string {
	return obsText
		.replace(/^(\s*(?:>\s*)*)(`{3,}|~{3,})[ \t]*([^\n]*)$/gm, (_m: string, pre: string, fence: string, info: string) => `${pre}${fence[0].repeat(3)}${toNotionLang(info)}`)
		.replace(/!\[\[[^\]]*\]\]/g, "⟨media⟩")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "⟨media⟩")
		.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
		.replace(/\[\[([^\]|]*)\]\]/g, (_m, t: string) => t.split("/").pop()!.split("#")[0])
		.replace(/^\s*\d+[.)]/gm, "1.")
		.replace(/^\s*[-*+](\s)/gm, "-$1")
		.replace(/(^|\n)\s*>/g, "$1")
		.replace(/\|\s*:?-{3,}:?\s*/g, "|---")
		.replace(/\s+/g, "");
}
