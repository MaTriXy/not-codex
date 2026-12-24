import { visitMarkdownLines, markdownLinkDestinationScanner } from "./SearchMarkdown.ts";
// A file mention stores `__init__.py` as `[\_\_init\_\_.py](...)`; the index
// holds the label as it reads, so search can find the name as typed. As CommonMark allows, a label
// may hold balanced brackets or nested images, an address balanced or escaped parentheses, or spaces
// inside <...> (as file citations and image embeds write it), and either address may carry a "title".
const ESCAPE = /\\([!-/:-@[-`{-~])|&#9([13]);/y;
const DRIVE_PATH = /(?<!\w)[A-Za-z]:[\\/]\S*/y;

const indexLineBackticks = (text: string, start: number, limit: number) => {
  const runs = new Map<number, number[]>();
  let j = start;
  while (j < limit) {
    j = text.indexOf("`", j);
    if (j === -1 || j >= limit) break;
    let end = j + 1;
    while (end < limit && text[end] === "`") end += 1;
    const len = end - j;
    const list = runs.get(len);
    if (list) list.push(j);
    else runs.set(len, [j]);
    j = end;
  }
  return runs;
};

export const plainSearchText = (base: string) => {
  if (
    !base.includes("\\") &&
    !base.includes("&#9") &&
    (!base.includes("[") || !base.includes("]("))
  ) {
    return base;
  }

  const literals = new Map<number, { end: number }>();
  if (/ {4}|\t|```|~~~/.test(base)) {
    visitMarkdownLines(base.replace(/\r(?!\n)/g, "\n"), (line, start, code) => {
      if (code) literals.set(start, { end: start + line.length });
    });
  }

  // Scan raw Markdown for delimiters. Decode only the prose we emit so escapes in
  // code stay literal and decoded brackets never become link syntax.
  const tokens: string[] = [];
  const stack: Array<{ open: "[" | "!["; tokenIndex: number; active: boolean }> = [];
  const activeLinks: Array<{ active: boolean }> = [];
  const backtickCursors = new Map<number, number>();
  let lineBackticks: Map<number, number[]> | null = null;
  let scanDestination: ReturnType<typeof markdownLinkDestinationScanner> | undefined;
  let nextLf = -2;
  let nextCr = -2;
  let driveEnd = 0;
  let sliceStart = 0;

  const flushRaw = (end: number) => {
    if (end > sliceStart) tokens.push(base.slice(sliceStart, end));
  };

  const currentLineEnd = (from: number) => {
    if (nextLf === -2 || (nextLf !== -1 && nextLf < from)) {
      nextLf = base.indexOf("\n", from);
    }
    if (nextCr === -2 || (nextCr !== -1 && nextCr < from)) {
      nextCr = base.indexOf("\r", from);
    }
    if (nextLf === -1) return nextCr === -1 ? base.length : nextCr;
    return nextCr === -1 || nextLf < nextCr ? nextLf : nextCr;
  };

  for (let i = 0; i < base.length; ) {
    const ch = base[i]!;
    const literal = literals.get(i);
    if (literal) {
      i = literal.end;
      continue;
    }
    // Keep drive paths intact across brackets, as in C:\logs[old]\.t3.
    if (ch === ":" && i > 0 && i >= driveEnd) {
      DRIVE_PATH.lastIndex = i - 1;
      if (DRIVE_PATH.test(base)) driveEnd = DRIVE_PATH.lastIndex;
    }
    if ((ch === "\\" && i >= driveEnd) || ch === "&") {
      ESCAPE.lastIndex = i;
      const escape = ESCAPE.exec(base);
      if (escape) {
        flushRaw(i);
        tokens.push(escape[1] ?? (escape[2] === "1" ? "[" : "]"));
        i = ESCAPE.lastIndex;
        sliceStart = i;
        continue;
      }
    }
    if (ch === "\n" || ch === "\r") {
      stack.length = 0;
      activeLinks.length = 0;
      lineBackticks = null;
      backtickCursors.clear();
      i += 1;
      continue;
    }
    if (ch === "`") {
      let openEnd = i + 1;
      while (openEnd < base.length && base[openEnd] === "`") openEnd += 1;
      const ticks = openEnd - i;
      if (lineBackticks === null) {
        lineBackticks = indexLineBackticks(base, openEnd, currentLineEnd(openEnd));
      }
      const positions = lineBackticks.get(ticks);
      let closeStart = -1;
      if (positions !== undefined) {
        let cursor = backtickCursors.get(ticks) ?? 0;
        while (cursor < positions.length && positions[cursor]! < openEnd) cursor += 1;
        if (cursor < positions.length) {
          closeStart = positions[cursor]!;
          cursor += 1;
        }
        backtickCursors.set(ticks, cursor);
      }
      if (closeStart !== -1) {
        const closeEnd = closeStart + ticks;
        flushRaw(i);
        tokens.push(base.slice(i, closeEnd));
        i = closeEnd;
        sliceStart = i;
        continue;
      }
      i = openEnd;
      continue;
    }
    if (ch === "[" || (ch === "!" && base[i + 1] === "[")) {
      const open = ch === "[" ? "[" : "![";
      flushRaw(i);
      const frame: { open: "[" | "!["; tokenIndex: number; active: boolean } = {
        open,
        tokenIndex: tokens.length,
        active: true,
      };
      stack.push(frame);
      if (open === "[") activeLinks.push(frame);
      tokens.push(open);
      i += open.length;
      sliceStart = i;
      continue;
    }
    if (ch === "]" && stack.length > 0) {
      flushRaw(i);
      const frame = stack.pop()!;
      if (frame.open === "[" && frame.active) activeLinks.pop();
      const destination =
        frame.active && base[i + 1] === "("
          ? (scanDestination ??= markdownLinkDestinationScanner(base))(i + 1)
          : null;
      if (
        destination !== null &&
        destination.end <= currentLineEnd(i + 1) &&
        (base[destination.hrefStart] !== "<" ||
          base.slice(destination.hrefStart, destination.hrefEnd) === "<>")
      ) {
        tokens[frame.tokenIndex] = "";
        if (frame.open === "[") {
          for (const ancestor of activeLinks) ancestor.active = false;
          activeLinks.length = 0;
        }
        i = destination.end;
        sliceStart = i;
        continue;
      }
      tokens.push("]");
      i += 1;
      sliceStart = i;
      continue;
    }
    i += 1;
  }

  flushRaw(base.length);
  return tokens.join("");
};

// Store a second string only when Markdown or Unicode normalization changed the text.
export function storedSearchText(text: string) {
  const plain = plainSearchText(text).normalize("NFC");
  return plain === text ? null : plain;
}

// Hiragana, Katakana, Han and Hangul letters, without the marks and punctuation in their blocks
// that the pair index's tokenizer would split a pair on.
const CJK_LETTER =
  "\\u3041-\\u3096\\u309d-\\u309f\\u30a1-\\u30fa\\u30fc-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff";
const CJK_WORD = new RegExp(`^[${CJK_LETTER}]{2,}$`);
const CJK_RUNS = new RegExp(`[${CJK_LETTER}]{2,}`, "g");
// Decomposed Hangul starts at U+1100; nothing below it is or composes to a CJK letter.
const MAY_HOLD_CJK = /[\u1100-\uffff]/;

/** Whether `token` is made of the letters the CJK pair index holds, so its pairs can be looked up. */
export const isCjkWord = (token: string) => CJK_WORD.test(token);

/**
 * Every two adjacent CJK letters of `text`, each once and space-separated, or null when it has
 * none. Trigrams cannot find a two-character word, which is a common one in these scripts, so
 * the pair index holds these instead. Queries are NFC, so the text is read that way too.
 */
export const cjkSearchPairs = (text: string): string | null => {
  if (!MAY_HOLD_CJK.test(text)) return null;
  const seen = new Set<number>();
  const pairs: string[] = [];
  // The regex skips non-CJK text natively; only letters inside a run are read one by one.
  for (const [run] of text.normalize("NFC").matchAll(CJK_RUNS)) {
    for (let i = 1; i < run.length; i += 1) {
      const key = (run.charCodeAt(i - 1) << 16) | run.charCodeAt(i);
      if (!seen.has(key)) {
        seen.add(key);
        pairs.push(run.slice(i - 1, i + 1));
      }
    }
  }
  return pairs.length === 0 ? null : pairs.join(" ");
};
