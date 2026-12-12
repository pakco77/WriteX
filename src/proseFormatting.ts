import { GFM, parser } from "@lezer/markdown";

type Range = { from: number; to: number };
type TextEdit = Range & { text: string };
export interface BodyFormattingPlan {
  markdown: string;
  edits: TextEdit[];
}
const markdownParser = parser.configure(GFM);
const fields = /\b(?:[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+|[a-z]+(?:[A-Z][A-Za-z0-9]*)+)\b/g;
// A comparison may share its unit on the right ("840 → 420 毫秒"). Do not pair
// unrelated numbers simply because they are next to each other in the same sentence.
const qualifier = "(?:不超过|不低于|不到|超过|少于|至少|至多|大约|接近|约|近|[≤≥≈])";
const number = "[+−-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?";
const unit = "(?:毫秒|微秒|秒钟|秒|分钟|小时|港元|港币|美元|美金|人民币|元|块钱|倍|％|%|ms\\b|s\\b|GB\\b|MB\\b|KB\\b|MHz\\b|kHz\\b|tokens?\\/s\\b)";
const amount = `(?:${qualifier}[ \\t]*)?(?:(?:HK\\$|US\\$|[$¥￥])[ \\t]*)?${number}(?:[ \\t]*${unit})?`;
const measures = new RegExp(`(?<![\\w.])${amount}(?![\\d.])`, "giu");
const standaloneMeasure = new RegExp(`^${amount}$`, "iu");
export const isEditorialMeasure = (s: string) => standaloneMeasure.test(s) && /[^\d.,+−\s-]/u.test(s);
function dimension(s: string): string {
  if (/港[元币]|HK\$/i.test(s)) return "HKD";
  if (/美元|美金|US\$|\$/i.test(s)) return "USD";
  if (/人民币|元|块钱|[¥￥]/.test(s)) return "CNY";
  if (/tokens?\/s$/i.test(s)) return "speed";
  if (/秒|分钟|小时|(?:ms|s)$/i.test(s)) return "time";
  if (/[KMG]B$/i.test(s)) return "bytes";
  if (/Hz$/i.test(s)) return "frequency";
  return s.match(/[%％倍]$/)?.[0].replace("％", "%") ?? "";
}

interface Prose extends Range { raw: string; protected: Range[]; strong: Range[] }
const overlaps = (a: Range, b: Range) => a.from < b.to && b.from < a.to;
const plainAt = (p: Prose, from: number, to: number) => from < to && !p.protected.some(r => overlaps(r, { from, to }));

/** Ask the Markdown parser for original offsets, never find a rendered phrase back in the note. */
function proseParagraphs(source: string): Prose[] {
  const tree = markdownParser.parse(source);
  const protectedBlocks: Range[] = [];
  const front = /^\uFEFF?---[ \t]*\r?\n/.exec(source);
  if (front) {
    const close = /^(?:---|\.\.\.)[ \t]*(?=\r?$)/gm; close.lastIndex = front[0].length;
    const end = close.exec(source); protectedBlocks.push({ from: 0, to: end ? end.index + end[0].length : source.length });
  }
  // These Obsidian constructs can span blank lines. Markers in code/math/metadata
  // must not open a comment in the following article.
  const special = /%%|\$\$|<!--/g;
  for (let m; (m = special.exec(source));) {
    if (protectedBlocks.some(r => r.from <= m.index && m.index < r.to)) continue;
    let opaque = false;
    for (let n = tree.resolveInner(m.index, 1); n; n = n.parent!) {
      if (/^(?:FencedCode|CodeBlock|InlineCode|Link|Image|Table|Blockquote)$/.test(n.name)) { opaque = true; break; }
    }
    if (opaque || source[m.index - 1] === "\\") continue;
    const endMarker = m[0] === "<!--" ? "-->" : m[0], end = source.indexOf(endMarker, special.lastIndex);
    const to = end < 0 ? source.length : end + endMarker.length;
    protectedBlocks.push({ from: m.index, to }); special.lastIndex = to;
  }
  const out: Prose[] = [];
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) {
    if (n.name !== "Paragraph") continue;
    const raw = source.slice(n.from, n.to);
    if (protectedBlocks.some(r => overlaps(r, n!)) || /^(?:\s*\[\^[^\]]+\]:|\s*[*_]*图\s*\d|\s*[*_]*Fig(?:ure)?\.?\s*\d)/iu.test(raw)) continue;
    const blocked: Range[] = [], strong: Range[] = []; let skip = false;
    for (let child = n.firstChild; child; child = child.nextSibling) {
      if (/^(?:HTMLTag|Image|HTMLBlock|Comment|ProcessingInstruction)$/.test(child.name)) { skip = true; break; }
      blocked.push({ from: child.from, to: child.to });
      if (child.name === "StrongEmphasis") strong.push({ from: child.from, to: child.to });
    }
    if (skip) continue;
    // Keep wikilinks/embeds, existing highlight, inline math, tags, and block IDs literal.
    for (const m of raw.matchAll(/!?\[\[[^\n]*?(?:\]\]|$)|==[^\n]*?(?:==|$)|(?<![\w\\$])\$(?![\s$])[^\n$]+?\$(?!\w)|(?:^|(?<=\s))[#^][\p{L}\p{N}_/-]+/gu)) {
      blocked.push({ from: n.from + m.index, to: n.from + m.index + m[0].length });
    }
    out.push({ from: n.from, to: n.to, raw, protected: blocked, strong });
  }
  return out;
}

class Insertions {
  private readonly at = new Map<number, { order: number; text: string }[]>();
  private readonly wrapped: Range[] = [];
  private readonly newline: string;
  constructor(newline: string) { this.newline = newline; }
  add(pos: number, text: string, order: number) {
    const at = this.at.get(pos) ?? [];
    if (!at.some(e => e.order === order && e.text === text)) at.push({ order, text });
    this.at.set(pos, at);
  }
  wrap(p: Prose, from: number, to: number, marker: string): boolean {
    if (!plainAt(p, from, to) || this.wrapped.some(r => overlaps(r, { from, to }))) return false;
    this.wrapped.push({ from, to });
    // CommonMark cannot close **40%** immediately before a Chinese word,
    // nor open **$19** immediately after one. Use a typographic space only when required.
    const left = p.raw[from - p.from - 1] ?? "", first = p.raw[from - p.from], last = p.raw[to - p.from - 1], right = p.raw[to - p.from] ?? "";
    const punct = (c: string) => /[\p{P}\p{S}]/u.test(c), word = (c: string) => /[\p{L}\p{N}]/u.test(c);
    this.add(from, marker === "**" && punct(first) && word(left) ? " " + marker : marker, 3);
    this.add(to, marker === "**" && punct(last) && word(right) ? marker + " " : marker, 0);
    return true;
  }
  paragraph(pos: number, atLineStart = false) { this.add(pos, atLineStart ? this.newline : this.newline + this.newline, 1); }
  finish(source: string): BodyFormattingPlan {
    const edits = [...this.at].sort(([a], [b]) => a - b).map(([pos, items]) => ({ from: pos, to: pos, text: items.sort((a, b) => a.order - b.order).map(i => i.text).join("") }));
    let start = 0; const pieces: string[] = [];
    for (const e of edits) { pieces.push(source.slice(start, e.from), e.text); start = e.from; }
    return { edits, markdown: edits.length ? pieces.join("") + source.slice(start) : source };
  }
}

function markComparison(p: Prose, ins: Insertions): void {
  const values = [...p.raw.matchAll(measures)];
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1], b = values[i], ae = a.index + a[0].length;
    const bridge = p.raw.slice(ae, b.index).replace(/\*\*|==/g, "").trim();
    if (!/^(?:[降增涨升提减缩回扩跌]?[长短少高低加幅]?(?:到|至|为)|变(?:成|为)|改(?:为|成)|[→⇒]|vs\.?|对比|[，,；;]\s*(?:优化后|调整后|改后|现在|现价|实测)(?:是|为)?\s*)$/iu.test(bridge)) continue;
    const ad = dimension(a[0]), bd = dimension(b[0]);
    if ((!ad && !bd) || (ad && bd && ad !== bd)) continue;
    const prior = p.raw.slice(Math.max(0, a.index - 7), a.index).replace(/\*\*/g, "").trimEnd();
    if ((!ad || !bd) && !/[→⇒]/u.test(bridge) && !/(?:从|由|原先|原本|原价|原来)$/u.test(prior)) continue;
    // An authored bold measurement counts as its half of the pair. Code and links don't.
    const editable = (m: RegExpMatchArray) => {
      const x = p.from + m.index!, y = x + m[0].length;
      return plainAt(p, x, y) || p.raw.slice(m.index! - 2, m.index!) === "**" && p.raw.slice(m.index! + m[0].length, m.index! + m[0].length + 2) === "**" && p.protected.some(r => r.from === x - 2 && r.to === y + 2);
    };
    if (!editable(a) || !editable(b)) continue;
    for (const m of [a, b]) ins.wrap(p, p.from + m.index, p.from + m.index + m[0].length, "**");
    break;
  }
}

const focusLabel = /^(?:结论|要点|建议|原则|关键|换句话说|这意味着)(?:是[：:]?|[：:])[ \t]*/u;
const contrast = /(?:不是|并非|不在于)[^。！？]{1,20}[，,]?\s*(?:而是|而在于)/u;
function markFocus(p: Prose, ins: Insertions): boolean {
  for (const m of p.raw.matchAll(/[^。！？!?；;\n]+(?:[。！？!?；;][”’」』]?)?/gu)) {
    const leading = m[0].length - m[0].trimStart().length;
    const sentence = m[0].trim(), label = focusLabel.exec(sentence);
    if (!label && !contrast.test(sentence)) continue;
    const value = sentence.slice(label?.[0].length ?? 0).replace(/[。！？!?；;][”’」』]?$/u, "");
    if (value.length < 6 || value.length > 48 || !/[\p{L}]/u.test(value)) continue;
    const sentenceStart = m.index + leading;
    const start = p.from + sentenceStart + (label?.[0].length ?? 0);
    if (ins.wrap(p, start, start + value.length, "**")) {
      // Don't present judgments as quotations or strip uncertainty from a sentence.
      if (label && sentenceStart > 0 && /[。！？!?]\s*$/u.test(p.raw.slice(0, sentenceStart))) ins.paragraph(p.from + sentenceStart);
      return true;
    }
    return false; // the author already styled this sentence; do not hunt for a substitute
  }
  return false;
}
interface Step extends Range { p: Prose; label: string; sequence: number; unit: string; endOfLine: number }
function markSteps(ps: Prose[], source: string, ins: Insertions): Set<Prose> {
  const items: Step[] = [];
  for (const p of ps) for (const m of p.raw.matchAll(/^(第([一二三四五六七八九]|[1-9])(步|层|条|项|点|种)(?:[：:、]|(?=是)))([^\n\r]+)$/gmu)) {
    const from = p.from + m.index, to = from + m[1].replace(/[：:、]$/u, "").length;
    if (!m[4].trim() || !plainAt(p, from, to)) continue;
    items.push({ p, from, to, label: m[1], unit: m[3], sequence: Number(m[2]) || "一二三四五六七八九".indexOf(m[2]) + 1, endOfLine: from + m[0].length });
  }
  const lists = new Set<Prose>();
  for (let i = 0; i < items.length;) {
    const first = items[i]; let end = i + 1;
    while (end < items.length && items[end].unit === first.unit && items[end].sequence === items[end - 1].sequence + 1 && /^[ \t]*(?:\r?\n[ \t]*){1,2}$/u.test(source.slice(items[end - 1].endOfLine, items[end].from))) end++;
    if (first.sequence === 1 && end - i >= 2) {
      for (const item of items.slice(i, end)) {
        ins.add(item.from, "- ", 2); ins.wrap(item.p, item.from, item.to, "**"); lists.add(item.p);
      }
      if (first.from > first.p.from) ins.paragraph(first.from, true);
      const last = items[end - 1], after = source.slice(last.endOfLine, last.p.to).match(/^\r?\n(?=\S)/u);
      if (after) ins.paragraph(last.endOfLine + after[0].length, true);
    }
    i = end;
  }
  return lists;
}
function separateAuthoredVerdict(p: Prose, ins: Insertions): boolean {
  const last = p.strong.at(-1);
  if (!last || !/^[。！？!?」”’]*\s*$/u.test(p.raw.slice(last.to - p.from))) return false;
  const left = p.raw.slice(0, last.from - p.from), body = p.raw.slice(last.from - p.from + 2, last.to - p.from - 2);
  if (body.length < 10 || body.length > 52 || body.includes("\n") || left.trim().length < 9 || !/[：:]\s*$/u.test(left)) return false;
  ins.paragraph(last.from); return true;
}

// Source notes benefit from a few durable anchors. Count a name across distinct
// prose paragraphs, and prefer the author's definition over a frequent brand.
function markKeyTerms(ps: Prose[], ins: Insertions): void {
  interface Candidate { word: string; first: Prose; pos: number; paragraphs: Set<Prose>; defined: boolean; authored: boolean }
  const choices = new Map<string, Candidate>();
  const remember = (p: Prose, word: string, at: number, defined: boolean) => {
    if (word.length < 2 || word.length > 28) return;
    const pos = p.from + at, marked = p.strong.some(r => r.from === pos - 2 && r.to === pos + word.length + 2);
    if (!marked && !plainAt(p, pos, pos + word.length)) return;
    let c = choices.get(word);
    if (!c) { c = { word, first: p, pos, paragraphs: new Set(), defined: false, authored: false }; choices.set(word, c); }
    c.paragraphs.add(p); c.defined ||= defined; c.authored ||= marked;
  };
  for (const p of ps) {
    for (const m of p.raw.matchAll(/(?:^|[，。；：\s])(?:所谓)?(?:\*\*)?([\p{Script=Han}A-Za-z]{2,10})(?:\*\*)?(?=是指|指的是|是从|是衡量|是用来)/gu)) {
      remember(p, m[1], m.index + m[0].lastIndexOf(m[1]), true);
    }
    for (const m of p.raw.matchAll(/\b[A-Z][A-Za-z0-9-]{1,}(?: [A-Z][A-Za-z0-9-]{1,}){0,2}\b/g)) {
      if (m[0].includes(" ") || /[A-Z0-9]/.test(m[0].slice(1)) || m[0].length >= 5) remember(p, m[0], m.index, false);
    }
  }
  const ranked = [...choices.values()].filter(c => c.defined || c.paragraphs.size >= 2)
    .sort((a, b) => Number(b.defined) - Number(a.defined) || b.paragraphs.size - a.paragraphs.size || b.word.length - a.word.length);
  const limit = Math.min(6, Math.max(2, Math.ceil(ps.reduce((n, p) => n + p.raw.length, 0) / 650)));
  const marked = new Set<Prose>();
  for (const c of ranked.slice(0, limit)) {
    if (c.authored || c.first.strong.length || marked.has(c.first)) continue;
    if (ins.wrap(c.first, c.pos, c.pos + c.word.length, "**")) marked.add(c.first);
  }
}

function breakLongProse(p: Prose, ins: Insertions): void {
  if (p.raw.length < 165 || p.raw.includes("\n")) return;
  let start = 0;
  for (const m of p.raw.matchAll(/[。！？][”’」』]?/gu)) {
    const end = m.index + m[0].length;
    if (end - start < 78 || p.raw.length - end < 40 || !plainAt(p, p.from + m.index, p.from + end)) continue;
    ins.paragraph(p.from + end); start = end;
  }
}

/** All changes are insertions against the *exact* editor snapshot; no Markdown round trip. */
function planLF(source: string): BodyFormattingPlan {
  const paragraphs = proseParagraphs(source), ins = new Insertions("\n");
  const steps = markSteps(paragraphs, source, ins);
  for (const p of paragraphs) {
    markComparison(p, ins);
    const focus = separateAuthoredVerdict(p, ins) || markFocus(p, ins);
    for (const m of p.raw.matchAll(fields)) ins.wrap(p, p.from + m.index, p.from + m.index + m[0].length, "`");
    if (!focus && !steps.has(p)) breakLongProse(p, ins);
  }
  markKeyTerms(paragraphs.filter(p => !steps.has(p)), ins);
  return ins.finish(source);
}


// Lezer consumes LF text. Translate only insertions back to the original buffer;
// never normalize a user's existing line endings as a side effect of formatting.
export function planBodyFormatting(source: string): BodyFormattingPlan {
  if (!source.includes("\r")) return planLF(source);
  const crlf: number[] = [];
  const normalized = source.replace(/\r\n?/g, (m, at: number) => {
    if (m.length === 2) crlf.push(at - crlf.length);
    return "\n";
  });
  const plan = planLF(normalized);
  if (!plan.edits.length) return { markdown: source, edits: [] };
  let offset = 0, start = 0; const pieces: string[] = [];
  const eol = source.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const edits = plan.edits.map(e => {
    while (offset < crlf.length && crlf[offset] < e.from) offset++;
    const from = e.from + offset, text = e.text.replaceAll("\n", eol);
    pieces.push(source.slice(start, from), text); start = from;
    return { from, to: from, text };
  });
  return { edits, markdown: pieces.join("") + source.slice(start) };
}
