import { obsidianToNotion } from "../src/core/to-notion";
import { notionToObsidian } from "../src/core/to-obsidian";
const ctxN: any = { resolveWikilink: (t: string, a?: string, sub?: string) => ({ url: t === "Synced" ? "https://www.notion.so/" + "b".repeat(32) : null, label: a || (sub ? `${t} › ${sub}` : t) }), registerAsset: (t: string, c: string, k: string) => `NBASSET0X${k}`, inlineEmbed: (t: string, a?: string) => a || t };
const ctxO: any = { resolveMention: (u: string, l?: string) => `[[${l ?? u}]]`, resolveAsset: (r: any) => `![[${r.url.split("/").pop().split("?")[0]}${r.caption ? "|" + r.caption : ""}]]`, resolvePage: (u: string, t: string) => `[[${t}]]` };
const O = (s: string) => obsidianToNotion(s, ctxN).chunks.filter(Boolean).join("\n\n");
const N = (s: string) => notionToObsidian(s, ctxO).chunks.filter(Boolean).join("\n\n");
const cases: [string, string][] = [
  ["callout title", "> [!tip] Qızıl qayda\n> Mətn **qalın**"],
  ["callout emoji title + color", "> [!note|red] 🔥\n> Diqqət"],
  ["callout custom type", "> [!Mənası]+ Söz\n> izah"],
  ["question folded", "> [!question]- Sual 1\n> Cavab"],
  ["quote colors", "> [!quote|bg-red|fg-green]\n> Sətir 1\nSətir 2 (lazy)"],
  ["quote green bg", "> [!quote|green bg]\n> yaşıl fon"],
  ["plain quote", "> sadə sitat\n> ikinci sətir"],
  ["align center", "> [!center]\n> Mərkəzdə mətn"],
  ["cols callout", "> [!cols]\n> > [!tip] TCP\n> > - Bağlantı\n>\n> > [!warning] UDP\n> > - Sürətli"],
  ["col markers", "%% col-start %%\n%% col-break:40 %%\nSol\n\n%% col-break:60 %%\nSağ\n%% col-end %%"],
  ["ptb table", "| <span class=\"ptb\" data-w=\"111\">Key</span> | Value |\n| --- | --- |\n| <span class=\"ptb\" style=\"background:#E2F5EA\">**A**</span> | x<br>y |"],
  ["inline html", "Rəng <span style=\"color:#d9730d\">narıncı</span>, ==sarı==, <u>alt</u>, H<sub>2</sub>O, <kbd>Ctrl</kbd>, <VirtualHost *:80>"],
  ["heading colored", "### <span style=\"color:#9065b0\">Bənövşəyi</span>"],
  ["footnote", "Mətn[^1] burada.\n\n[^1]: İzah mətni"],
  ["math", "Inline $E=mc^2$ və $5 qiymət.\n\n$$x^2$$"],
  ["code with backticks", "````markdown\n```js\nx\n```\n````"],
  ["nested tasks", "- [ ] bir\n\t- [x] iki\n\t\t- üç\n1. a\n2. b"],
  ["embeds", "![[foto.png|Şəkil|300]]\n\n![alt](https://example.com/a.png)\n\n![[Synced]]\n\n![[doc.pdf]]"],
  ["links", "[[Synced]], [[Synced#Başlıq|bax]], [[Yox]], [md](Synced.md), [web](https://x.az)"],
  ["comment + raw", "Mətn %%gizli%% son\n\n%%notion-raw\n<table-of-contents color=\"blue\" />\n%%"],
  ["blockref", "Paraqraf ^abc123"],
];
for (const [name, src] of cases) {
  const n = O(src);
  const back = N(n);
  console.log(`\n### ${name}\n--- obsidian\n${src}\n--- notion\n${n}\n--- back\n${back}`);
}
const ncases: [string, string][] = [
  ["p color", "<p color=\"blue_bg\">\nMavi fon paraqraf\n</p>"],
  ["h2 color", "<h2 color=\"red\">\nQırmızı başlıq\n</h2>"],
  ["ul li color", "<ul>\n<li color=\"green\">yaşıl</li>\n<li>adi</li>\n</ul>"],
  ["todo color", "<todo checked=\"true\" color=\"red\">\nEdildi\n</todo>"],
  ["toggle heading", "<toggle heading=\"h2\">\nBölmə\n\nİçərik\n</toggle>"],
  ["synced", "<synced-block url=\"https://www.notion.so/x\">\nSinxron mətn\n</synced-block>"],
  ["bookmark embed", "<bookmark source=\"https://a.az\" />\n\n<embed source=\"https://youtube.com/watch?v=1\" />"],
  ["mention date", "Bax <mention url=\"https://www.notion.so/" + "c".repeat(32) + "\">Səhifə</mention>, tarix <date start=\"2026-01-05\" />, <mention url=\"user://123\">Huseyn</mention>"],
  ["unknown", "<unknown url=\"https://www.notion.so/x#y\" alt=\"breadcrumb\" />"],
  ["escaped", "Mətn \\<pod-name> və CATALINA\\_HOME"],
  ["file blocks", "<pdf source=\"https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b/doc.pdf?X-Amz=1\">Sənəd</pdf>\n\n<video source=\"https://youtube.com/x\" />"],
  ["callout no icon", "<callout>\nAdi callout\n</callout>"],
  ["equation", "<equation>\na+b\n</equation>"],
  ["empty", "Bir\n\n<p />\n\n<empty-block/>\n\nİki"],
];
for (const [name, src] of ncases) {
  const o = N(src);
  console.log(`\n### N: ${name}\n--- notion\n${src}\n--- obsidian\n${o}\n--- back\n${O(o)}`);
}
