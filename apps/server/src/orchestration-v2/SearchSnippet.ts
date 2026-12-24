import { visitMarkdownLines } from "./SearchMarkdown.ts";
let segmenter: Intl.Segmenter | undefined;

const isSinhalaConsonant = (code: number) => code >= 0x0d9a && code <= 0x0dc6;

function continuesCluster(text: string, end: number): boolean {
  // Segmenter can put a dependent vowel sign (Myanmar ါ) in its own cluster.
  if (/^\p{M}/u.test(text.slice(end, end + 2))) return true;

  const prev = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  // NFKC spells Thai ำ and Lao ຳ as nikhahit + aa across two ICU clusters.
  if ((prev === 0x0e4d && next === 0x0e32) || (prev === 0x0ecd && next === 0x0eb2)) {
    return true;
  }

  // Sinhala conjuncts use al-lakuna + ZWJ (or ZWJ + al-lakuna), outside UAX #29 GB9c.
  return (
    end >= 3 &&
    isSinhalaConsonant(next) &&
    ((prev === 0x200d && text.charCodeAt(end - 2) === 0x0dca) ||
      (prev === 0x0dca && text.charCodeAt(end - 2) === 0x200d)) &&
    isSinhalaConsonant(text.charCodeAt(end - 3))
  );
}

// Built on first use: constructing ICU segmenters at import is a measurable share of server cold boot.
export function graphemeSegmenter(): Intl.Segmenter {
  return (segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" }));
}

/** The letter holding `text[index]`; `index` must be inside `text`. */
export function graphemeBounds(text: string, index: number): { start: number; end: number } {
  const segments = graphemeSegmenter().segment(text);
  const cluster = segments.containing(index)!;
  let start = cluster.index;
  let end = start + cluster.segment.length;
  while (start > 0 && continuesCluster(text, start)) {
    start = segments.containing(start - 1)!.index;
  }
  while (end < text.length && continuesCluster(text, end)) {
    end += segments.containing(end)!.segment.length;
  }
  return { start, end };
}
/**
 * The text of a <sup> or <sub> number in Unicode script digits, so 10<sup>9</sup> stays distinct
 * from 109 in plain text. Signs can sit on either side, as in 10⁻³ and Ca²⁺, or stand alone when
 * formatting splits them from the digits. Spaces stay in place. Anything else returns null.
 */
export function scriptNumber(tagName: string, text: string): string | null {
  const tag = tagName.toLowerCase();
  if ((tag !== "sup" && tag !== "sub") || !/^\s*[\d+−-][\d+−\s-]*$/u.test(text)) return null;
  const glyphs = tag === "sup" ? "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻" : "₀₁₂₃₄₅₆₇₈₉₊₋";
  return text.replace(/\S/gu, (char) => glyphs[/\d/u.test(char) ? +char : char === "+" ? 10 : 11]!);
}
const SNIPPET_LENGTH = 240;

// Result rows show one line, so the match must sit near the start to be seen.
const SNIPPET_LEAD = 24;
// Script numbers, comments and tags never hold a backtick, so code spans pair as if they were
// text. Tags are lowercase and on one line, which leaves Array<Table> and a <b and c> alone.
const SNIPPET_MARKS =
  /`+|\*\*|\n[^\S\n]*\n|(?<!\\)(?:<(su[bp])>([\d+− -]+)<\/\1>|<!--(?:(?!-->|<!--)[^`\n])*-->|<\/?([a-z][a-z0-9]*)(?:[^\S\n]+(?:open|[a-z][\w:-]*=(?:"[^"`\n]*"|'[^'`\n]*'|[^\s"'=<>`]+)))*[^\S\n]*\/?>)/g;
const SNIPPET_TAGS = new Set([
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "input",
  "ins",
  "kbd",
  "li",
  "ol",
  "p",
  "picture",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "section",
  "source",
  "span",
  "strike",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "tt",
  "ul",
  "var",
]);
// Any other tag separates words, as <br> and <td> do.
const SNIPPET_INLINE_TAG =
  /^(?:a|b|code|del|em|i|ins|kbd|q|s|samp|span|strike|strong|su[bp]|tt|var)$/;

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
// Marks, joiners, presentation selectors and skin tones draw on the character before them.
const ATTACHED = /^[\p{Mark}\p{Emoji_Modifier}\u200d]/u;

// ASCII, the Katakana block, and basic Han break between one another, except for CRLF.
const isSimpleGrapheme = (code: number) =>
  code < 0x80 || (code >= 0x30a0 && code <= 0x30ff) || (code >= 0x4e00 && code <= 0x9fff);

function hasSimpleGraphemesAround(text: string, index: number): boolean {
  return isSimpleGrapheme(text.charCodeAt(index - 1)) && isSimpleGrapheme(text.charCodeAt(index));
}

/**
 * `text` from `start` to `end` without the bold marks, code marks and inline HTML a thread hides.
 * Stars that are not a bold pair stay: in code, with a space on the wrong side, or unpaired.
 * Marks pair over the whole paragraphs around the range, because the excerpt can hold only
 * one end of a span.
 */
function sliceWithoutMarks(text: string, start: number, end: number): string {
  // Only delimiters overlapping this slice can remove characters from it.
  const excerpt = text.slice(start, end);
  if (!/[*`<>]/.test(excerpt)) return excerpt;
  // A missed blank line only widens the context; the scan below finds every paragraph break.
  const from = Math.max(0, text.lastIndexOf("\n\n", start), text.lastIndexOf("\n\r\n", start));
  const breaks = [text.indexOf("\n\n", end - 1), text.indexOf("\n\r\n", end - 1)];
  const to = Math.max(end, Math.min(text.length, ...breaks.filter((index) => index !== -1)));
  const context = text.slice(from, to);
  const marks = Array.from(context.matchAll(SNIPPET_MARKS), (found) => ({
    at: found.index,
    mark: found[0],
    script: found[1] && scriptNumber(found[1], found[2]!),
    tag: found[3],
  }));
  const codeLines: Array<{ start: number; end: number }> = [];
  if (/ {4}|\t|```|~~~/.test(text)) {
    visitMarkdownLines(text.slice(0, to), (line, lineStart, code) => {
      if (code && lineStart + line.length > from)
        codeLines.push({ start: lineStart - from, end: lineStart - from + line.length });
    });
  }
  const codeClosers = new Map<number, number>();
  const laterRuns = new Map<string, number>();
  for (let index = marks.length - 1; index >= 0; index--) {
    const mark = marks[index]!.mark;
    if (mark.startsWith("\n")) {
      laterRuns.clear();
    } else if (mark.startsWith("`")) {
      const closer = laterRuns.get(mark);
      if (closer !== undefined) codeClosers.set(index, closer);
      laterRuns.set(mark, index);
    }
  }
  const hidden = new Map<number, string>();
  const openTags = new Map<string, number[]>();
  let opener: number | undefined;
  let codeLine = 0;
  for (let index = 0; index < marks.length; index++) {
    const { at, mark, script, tag } = marks[index]!;
    while (codeLine < codeLines.length && codeLines[codeLine]!.end <= at) codeLine++;
    if (mark.startsWith("\n")) {
      opener = undefined;
    } else if (!mark.startsWith("```") && (codeLines[codeLine]?.start ?? Infinity) <= at) {
      continue;
    } else if (mark.startsWith("`")) {
      const closer = codeClosers.get(index);
      if (closer !== undefined) {
        hidden.set(index, "").set(closer, "");
        index = closer;
      } else if (
        mark.length >= 3 &&
        /(?:^|\n) {0,3}$/.test(context.slice(Math.max(0, at - 4), at))
      ) {
        // A fence may run to the end of a block; an unmatched inline mark is literal text.
        hidden.set(index, "");
      }
    } else if (tag !== undefined) {
      if (!SNIPPET_TAGS.has(tag)) continue;
      const space = SNIPPET_INLINE_TAG.test(tag) ? "" : " ";
      if (tag.length === 1) {
        // A lone <a> or Vec<b> is text, so a bare one-letter tag goes only with its closer.
        const open = openTags.get(tag) ?? [];
        openTags.set(tag, open);
        if (mark.startsWith("</")) {
          const paired = open.pop();
          if (paired !== undefined) hidden.set(paired, space);
        } else {
          open.push(index);
          if (mark.length === 3) continue;
        }
      }
      hidden.set(index, space);
    } else if (mark.startsWith("<")) {
      if (script !== null) hidden.set(index, script ?? "");
    } else if (context[at - 1] === "/" && context[at + 2] === "/") {
      // A globstar in a path like src/**/a.ts is literal.
      continue;
    } else if (opener !== undefined && /\S/.test(context[at - 1] ?? " ")) {
      hidden.set(opener, "").set(index, "");
      opener = undefined;
    } else if (/\S/.test(context[at + 2] ?? " ")) {
      opener = index;
    }
  }
  const last = end - from;
  let cursor = start - from;
  let shown = "";
  for (const [index, replacement] of Array.from(hidden).sort(([a], [b]) => a - b)) {
    const { at, mark } = marks[index]!;
    if (at >= last) break;
    if (at + mark.length <= cursor) continue;
    shown += context.slice(cursor, Math.max(cursor, at)) + replacement;
    cursor = at + mark.length;
  }
  return shown + context.slice(cursor, last);
}

/**
 * Up to 240 characters starting a few words before the match at `matchStart`,
 * whitespace collapsed, with ellipses where the text was cut. The client finds
 * the highlights again in the result.
 */
export function buildSearchSnippet(text: string, matchStart: number): string {
  let start = Math.max(0, matchStart - SNIPPET_LEAD);
  const wordStart = text.slice(start, matchStart).search(/\s/);
  if (start > 0 && wordStart !== -1) start += wordStart + 1;
  // Cut between characters, not inside an emoji's surrogate pair or before a detached mark.
  while (
    start < matchStart &&
    (isLowSurrogate(text.charCodeAt(start)) || ATTACHED.test(text.slice(start, start + 2)))
  )
    start++;
  if (start > 0 && start < text.length && !hasSimpleGraphemesAround(text, start)) {
    // Start at a pair that resets flag pairing. Starting at LF also resets it.
    let segmentStart = start;
    while (segmentStart > 0 && !hasSimpleGraphemesAround(text, segmentStart)) {
      segmentStart--;
    }
    const segmentEnd = Math.min(text.length, start + SNIPPET_LENGTH * 2);
    const grapheme = graphemeBounds(text.slice(segmentStart, segmentEnd), start - segmentStart);
    const beforeGrapheme = segmentStart + grapheme.start;
    if (beforeGrapheme < start) {
      const afterGrapheme = segmentStart + grapheme.end;
      if (afterGrapheme <= matchStart) {
        start = afterGrapheme;
      } else if (matchStart - beforeGrapheme <= SNIPPET_LEAD) {
        start = beforeGrapheme;
      }
    }
  }
  // Collapsing whitespace shortens the text, so read more of it.
  let rawEnd = Math.min(text.length, start + SNIPPET_LENGTH * 2);
  if (rawEnd < text.length) {
    if (text[rawEnd - 1] === "\r" && text[rawEnd] === "\n") {
      rawEnd++;
    } else if (!hasSimpleGraphemesAround(text, rawEnd)) {
      rawEnd =
        start + graphemeBounds(text.slice(start, rawEnd + SNIPPET_LENGTH), rawEnd - start - 1).end;
    }
  }
  const shown = sliceWithoutMarks(text, start, rawEnd).replace(/\s+/g, " ").trim();
  // Stop between grapheme clusters: half a flag or a joined emoji draws as another character.
  let end = Math.min(shown.length, SNIPPET_LENGTH - 2);
  if (end < shown.length && !hasSimpleGraphemesAround(shown, end)) {
    end = graphemeBounds(shown, end).start;
  }
  const cut = end < shown.length || rawEnd < text.length;
  return `${start > 0 ? "…" : ""}${shown.slice(0, end)}${cut ? "…" : ""}`;
}
