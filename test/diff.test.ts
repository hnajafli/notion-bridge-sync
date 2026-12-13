import assert from "node:assert/strict";
import { SyncEngine } from "../src/sync/engine";
const engine = new SyncEngine({} as any, {} as any, {} as any, {} as any, { log() {}, async resolveConflict() { return "skip"; } } as any);
const pool = ["---", "Para A", "Para B", "- x\n- y", "```js\ncode\n```", "<callout icon=\"💡\" color=\"gray_bg\">\nhi\n</callout>", "# H", "Para A", "| a | b |\n| --- | --- |\n| 1 | 2 |", "<page url=\"https://www.notion.so/" + "a".repeat(32) + "\">Child</page>"];
function rnd(n: number) { return Math.floor(Math.random() * n); }
function apply(md: string, edits: { old_str: string; new_str: string }[]) {
  for (const e of edits) { const i = md.indexOf(e.old_str); assert.ok(i >= 0, "no match: " + JSON.stringify(e.old_str)); assert.equal(md.indexOf(e.old_str, i + 1), -1, "ambiguous: " + JSON.stringify(e.old_str) + " in " + JSON.stringify(md)); md = md.slice(0, i) + e.new_str + md.slice(i + e.old_str.length); }
  return md;
}
let ok = 0;
for (let iter = 0; iter < 3000; iter++) {
  const cur = Array.from({ length: 1 + rnd(9) }, () => pool[rnd(pool.length)]);
  let des = [...cur];
  for (let k = 0; k < 1 + rnd(4); k++) {
    const op = rnd(3);
    if (op === 0 && des.length) des.splice(rnd(des.length), 1);
    else if (op === 1) des.splice(rnd(des.length + 1), 0, `New ${rnd(1000)}`);
    else if (des.length) des[rnd(des.length)] = `Changed ${rnd(1000)}`;
  }
  const md = cur.join("\n\n");
  const edits = engine.diffEdits(md, cur, des);
  const out = apply(md, edits);
  // Child pages are never deleted: expected = desired plus any removed <page> chunks.
  const expectedNoPages = des.filter((c) => !c.startsWith("<page")).join("\n\n");
  const outNoPages = out.split("\n\n").filter((c) => !c.startsWith("<page")).join("\n\n");
  const norm = (s: string) => s.trim();
  // Simultaneous semantics: every old_str located in the ORIGINAL text, regions must not overlap.
  const regions = edits.map((e) => { const i = md.indexOf(e.old_str); assert.equal(md.indexOf(e.old_str, i + 1), -1, "not unique in original"); return [i, i + e.old_str.length, e.new_str] as const; }).sort((x, y) => x[0] - y[0]);
  for (let k = 1; k < regions.length; k++) assert.ok(regions[k][0] >= regions[k - 1][1], "overlap");
  let sim = md; for (const [a, b, n] of [...regions].reverse()) sim = sim.slice(0, a) + n + sim.slice(b);
  assert.equal(sim, out, "sequential and simultaneous results differ");
  assert.equal(norm(outNoPages), norm(expectedNoPages), `cur=${JSON.stringify(cur)}\ndes=${JSON.stringify(des)}\nedits=${JSON.stringify(edits)}\nout=${JSON.stringify(out)}`);
  const pagesBefore = cur.filter((c) => c.startsWith("<page")).length;
  assert.ok(out.split("<page").length - 1 >= Math.min(1, pagesBefore));
  ok++;
}
console.log(`✓ diffEdits randomized: ${ok} cases`);
