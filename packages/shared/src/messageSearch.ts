import type { OrchestrationThreadSearchMatch } from "@notcodex/contracts";
const ALPHANUMERIC = /[\p{L}\p{N}]/u;
// A vowel sign or accent; variation selectors follow emoji ("⚠️"), not letters.
const LETTER_MARK = /(?![\uFE00-\uFE0F\u{E0100}-\u{E01EF}])[\p{Mn}\p{Mc}]/u;
// Thai, Lao, Myanmar and Khmer have no spaces, so a letter after a mark stays their only word start.
const SPACELESS = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF]/;
const LOWERCASE = /\p{Ll}/u;
const UPPERCASE = /\p{Lu}/u;
const DIGIT = /\p{N}/u;
const COMBINING_MARKS = /\p{M}/gu;
// Accents with no composed form ("ẹ́", "е́") survive NFC; Indic and Thai vowel signs are not among them.
const COMBINING_ACCENTS = /[\u0300-\u036f]/g;
// A decomposed accent ("e\u0301") stays in folded text; a query is folded composed, without it.
const COMBINING_ACCENT = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\ufe20-\ufe2f]/;
const KANA_VOICING_MARK = /[\u3099\u309a]/;
// Emoji and other symbols can be searched for, so they start words too.
const SYMBOL = /\p{So}/u;
const JOIN_CONTROL = /[\u200C\u200D]/;
const APOSTROPHE = /['’]/;
const CURLY_APOSTROPHES = /[\u2018\u2019]/g;

export interface SearchRange {
  readonly start: number;
  readonly end: number;
}

// Letters with a stroke or no dot do not decompose, so NFKD leaves them; each has one plain look-alike.
const STROKE_LETTERS: Readonly<Record<string, string>> = {
  ł: "l",
  ø: "o",
  đ: "d",
  ð: "d",
  ħ: "h",
  ı: "i",
};

function foldCharacter(character: string): string {
  // A typed straight apostrophe finds a curly one: iOS keyboards type "’".
  return character
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace("ς", "σ")
    .replace(/[‘’]/, "'")
    .replace(/[łøđðħı]/, (letter) => STROKE_LETTERS[letter]!);
}

// Needs no limit: keys are single UTF-16 units, so it cannot outgrow the BMP.
const foldedUnitCache = new Map<string, string>();

function foldUnit(character: string): string {
  const cached = foldedUnitCache.get(character);
  if (cached !== undefined) return cached;
  const folded = foldCharacter(character);
  const unit = folded.length === 1 ? folded : character;
  foldedUnitCache.set(character, unit);
  return unit;
}

/**
 * `text` with case and accents folded one UTF-16 unit at a time, so offsets
 * and word starts still read from `text` and highlights need no mapping. A
 * letter that folds to more or less than one unit ("ß", "ﬁ") stays as it is.
 */
function foldInPlace(text: string): string {
  return text.replace(/[\u0080-\uffff]/g, foldUnit).toLowerCase();
}

function stripCombiningAccents(word: string): string {
  return word.replace(COMBINING_ACCENTS, "");
}

// Chinese and Japanese text has no spaces, so each ideograph or kana starts a word.
function isCjk(character: string): boolean {
  const code = character.codePointAt(0)!;
  return (
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

// Two Chinese, Japanese, or Korean characters already make a common word.
function hasCjkWord(token: string): boolean {
  return Array.from(token).some((character) => {
    const code = character.codePointAt(0)!;
    return isCjk(character) || (code >= 0xac00 && code <= 0xd7af);
  });
}

// "किताब" does not end a word in "किताबें" or "शक्" in "शक्\u200Dति": a vowel sign, or a
// joiner before a letter, continues the word. Decomposed accents are read as their letter.
function marksContinueWord(text: string, end: number): boolean {
  const character = text[end]!;
  return (
    (LETTER_MARK.test(character) && !COMBINING_ACCENT.test(character)) ||
    (JOIN_CONTROL.test(character) && ALPHANUMERIC.test(text[end + 1] ?? ""))
  );
}

// "ताब" is not a word in "किताब": the vowel sign continues the letter before it.
function continuesWord(previous: string, character: string): boolean {
  return (
    ALPHANUMERIC.test(previous) ||
    (LETTER_MARK.test(previous) && ALPHANUMERIC.test(character) && !SPACELESS.test(character))
  );
}

/**
 * Whether `character` starts a word after `previous` and `beforePrevious`
 * ("" at the start): after a non-letter, at a camelCase or digit boundary, or
 * at any Chinese or Japanese character. The one rule for titles and messages.
 */
function isWordStart(
  beforePrevious: string,
  previous: string,
  character: string,
  next: string,
): boolean {
  // "Julius’s": a possessive or contraction does not start a word.
  const afterApostrophe = APOSTROPHE.test(previous) && ALPHANUMERIC.test(beforePrevious);
  return (
    (ALPHANUMERIC.test(character) || SYMBOL.test(character)) &&
    !afterApostrophe &&
    (previous === "" ||
      !continuesWord(previous, character) ||
      (LOWERCASE.test(previous) && UPPERCASE.test(character)) ||
      // The last capital of an acronym starts the next word: "JSONSchema".
      (UPPERCASE.test(previous) && UPPERCASE.test(character) && LOWERCASE.test(next)) ||
      DIGIT.test(previous) !== DIGIT.test(character) ||
      isCjk(character))
  );
}

// The first position at or after `from` that is not a combining accent, so an
// acronym ends before "E\u0301diteur" as it does before "Éditeur".
function skipAccents(characters: ArrayLike<string>, from: number): number {
  let position = from;
  while (position < characters.length && COMBINING_ACCENT.test(characters[position]!)) position++;
  return position;
}

const QUOTE_OR_SPACE = /["'`“”‘’\s]/;
const DOUBLE_QUOTE = /["“”]/;

// Without the quotes and spaces around a query, so its words never start or end with a
// quote: 'fix sidebar'. A loop: a pattern for mixed runs backtracks on a long run of quotes.
function unwrapQuery(query: string): string {
  let start = 0;
  let end = query.length;
  while (start < end && QUOTE_OR_SPACE.test(query[start]!)) start++;
  while (end > start && QUOTE_OR_SPACE.test(query[end - 1]!)) end--;
  return query.slice(start, end);
}

/** Double quotes around the whole query ask for its words together, as typed: "fix sidebar". */
function isExactQuery(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.length > 2 && DOUBLE_QUOTE.test(trimmed[0]!) && DOUBLE_QUOTE.test(trimmed.at(-1)!);
}
const MID_WORD = 0.3;

// A two-letter Latin substring of a message is noise rather than a match.
const MESSAGE_TOKEN_MIN_LENGTH = 3;

/**
 * Keep accents: the server index folds Latin accents, and stripping marks breaks Korean/Japanese.
 * Every `long` token must match; `short` tokens only narrow hits. No long tokens means no search.
 * Two CJK characters count as long.
 */
export function messageSearchTokens(query: string): {
  readonly long: ReadonlyArray<string>;
  readonly short: ReadonlyArray<string>;
  /** Every token, in the order typed. */
  readonly words: ReadonlyArray<string>;
  /** The query is in double quotes: only its words together, as typed, match. */
  readonly exact: boolean;
} {
  const tokens = unwrapQuery(query)
    // The index stores apostrophes straight, as `indexedMessageText` writes them.
    .replace(CURLY_APOSTROPHES, "'")
    .normalize("NFC")
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  const searchable = (token: string) => {
    const length = Array.from(token).length;
    return length >= MESSAGE_TOKEN_MIN_LENGTH || (length === 2 && hasCjkWord(token));
  };
  return {
    long: tokens.filter(searchable),
    short: tokens.filter((token) => !searchable(token)),
    words: tokens,
    exact: isExactQuery(query),
  };
}

/**
 * The most whitespace between two words of an exact query in a message: a line
 * break and its indentation. The server's index reads only hits that close, so
 * the matcher must not accept more.
 */
export const EXACT_PHRASE_GAP = 16;
/** The most decomposed accents on the last letter of a phrase's word: "ệ" is two. */
export const PHRASE_WORD_ACCENTS = 3;

// Decomposed accents stay in folded text. Only a letter takes them, so a run of marks
// is read once from where a word ends rather than from each mark in it.
const accents = (most: string) => `(?:(?<=[\\p{L}\\p{N}])${COMBINING_ACCENT.source}{1,${most}})?`;
const between = accents(String(PHRASE_WORD_ACCENTS));

/**
 * The separate accents the server's index (SQLite's `remove_diacritics 1`) drops. Search
 * reads any run of them as part of the letter before it: "resume" in "résumé".
 * The index keeps other marks, so a word holding one inside is never a hit.
 */
export const INDEX_DROPPED_ACCENTS =
  "\u0300\u0301\u0302\u0303\u0304\u0306\u0307\u0308\u0309\u030a\u030b\u030c\u030f\u0311\u031b\u0323\u0324\u0325\u0326\u0327\u0328\u032d\u032e\u0330\u0331";
const DROPPED_ACCENT = new RegExp(`[${INDEX_DROPPED_ACCENTS}]`);
const inside = `(?:(?<=[\\p{L}\\p{N}])${DROPPED_ACCENT.source}+)?`;

// `word` as a pattern that also reads it with dropped accents on its letters, and
// with decomposed kana voicing marks when `voiced`. As in `wordEndAt`, a mark
// belongs to a kana only when the pair composes: "カ\u309a" is not "カ".
function accentedWordPattern(word: string, voiced = false): string {
  return Array.from(word, (character) => {
    const escaped = character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const marks = voiced
      ? ["\u3099", "\u309a"].filter((mark) => (character + mark).normalize("NFC").length === 1)
      : [];
    return marks.length > 0 ? `${escaped}[${marks.join("")}]?` : escaped;
  }).join(inside);
}

// Whitespace without a blank line: find in thread searches each paragraph apart.
const WITHIN_PARAGRAPH_GAP = String.raw`(?=\s)[^\S\n]*(?:\n[^\S\n]*)?`;
const NO_BLANK_LINE = String.raw`(?![^\S\n]*\n[^\S\n]*\n)`;

// An exact pattern leaves word boundaries to `findPhrase`.
function wordsTogether(
  words: ReadonlyArray<string>,
  exact: boolean,
  voiced = false,
): RegExp | null {
  // A word that folds to nothing would match anywhere.
  if (words.length < 2 || words.some((word) => word.length === 0)) return null;
  const escaped = words.map((word) => accentedWordPattern(word, voiced));
  return exact
    ? new RegExp(
        `${escaped.join(`${between}${NO_BLANK_LINE}\\s{1,${EXACT_PHRASE_GAP}}`)}${accents("")}`,
        "giu",
      )
    : new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped.join(`${between}${WITHIN_PARAGRAPH_GAP}`)}${between}(?!${COMBINING_ACCENT.source}*[\\p{L}\\p{N}])`,
        "giu",
      );
}

/**
 * Finds the query's words side by side as whole words, whatever whitespace is
 * between them, ignoring case and accents; null for a single word. An exact
 * query allows EXACT_PHRASE_GAP of whitespace between two words.
 */
function messagePhraseFinder(query: string) {
  const { words, exact } = messageSearchTokens(query);
  const phrase = wordsTogether(words, exact);
  // Accents typed or left out still read as written together: "cafe open"
  // in "Café open".
  const foldedPhrase = wordsTogether(
    words.map((word) => stripCombiningAccents(foldInPlace(word))),
    exact,
    true,
  );
  const queryNonAscii = NON_ASCII.test(query);
  // Apostrophes are straight in the query, and straightening keeps offsets.
  const straight = (value: string) => value.replace(CURLY_APOSTROPHES, "'");
  return (text: string, plain: string, folded: () => string): SearchRange | null =>
    (phrase && findPhrase(text, straight(plain), phrase)) ??
    (foldedPhrase && (queryNonAscii || NON_ASCII.test(text))
      ? findPhrase(text, straight(folded()), foldedPhrase)
      : null);
}

// "İ" lowercases to two units, which would shift every offset after it.
function lowerInPlace(text: string): string {
  const lower = text.toLowerCase();
  return lower.length === text.length ? lower : foldInPlace(text);
}

// Words written together, as typed, rank above the same words apart, as in
// titles; words near each other rank above words far apart.
const MESSAGE_PHRASE_BONUS = 0.25;
const MESSAGE_NEAR_BONUS = 0.1;
// About what a result row shows.
const MESSAGE_NEAR_SPAN = 60;

const NON_ASCII = /[\u0080-\uffff]/;
// A message token shorter than this must start a word: "fts" is not in "drafts".
const MESSAGE_WORD_START_LENGTH = 4;
const MESSAGE_PREFIX = 0.8;

// The last position at or before `from` that is not a combining accent, keeping
// index 0 for leading marks as `foldSearchField` does so "Cafe\u0301Tools" splits like "CaféTools".
function skipAccentsBack(text: string, from: number): number {
  let position = from;
  while (position > 0 && COMBINING_ACCENT.test(text[position]!)) position--;
  return position;
}

function startsWordAt(text: string, index: number): boolean {
  const character = text[index]!;
  // A token that opens with punctuation (such as ".ts") brings its own boundary.
  if (!ALPHANUMERIC.test(character) && !SYMBOL.test(character)) return true;
  const previousIndex = skipAccentsBack(text, index - 1);
  return isWordStart(
    text[skipAccentsBack(text, previousIndex - 1)] ?? "",
    text[previousIndex] ?? "",
    character,
    text[skipAccents(text, index + 1)] ?? "",
  );
}

// Whether a word ends right before an index of `text`. Decomposed accents there belong
// to the letter before them, so "cafe" ends a word in "Café" but not "Caféteria". The
// accent run around the last index is kept, so hits inside one run scan it once.
function makeWordEndCheck(text: string) {
  let run = { start: 0, end: -1 };
  const isAccent = (index: number) => COMBINING_ACCENT.test(text[index] ?? "");
  return (end: number) => {
    if (!isAccent(end) && !isAccent(end - 1)) {
      return (
        end >= text.length ||
        (!marksContinueWord(text, end) &&
          (!ALPHANUMERIC.test(text[end]!) || startsWordAt(text, end)))
      );
    }
    if (end < run.start || end > run.end) {
      let start = end;
      while (isAccent(start - 1)) start--;
      let after = end;
      while (isAccent(after)) after++;
      run = { start, end: after };
    }
    const next = text[run.end];
    if (next === undefined) return true;
    if (marksContinueWord(text, run.end)) return false;
    if (!ALPHANUMERIC.test(next)) return true;
    // As in `foldSearchField`, the accented letter stands before the next one: "CaféTools".
    return isWordStart(
      text[run.start - 2] ?? "",
      text[run.start - 1] ?? "",
      next,
      text[run.end + 1] ?? "",
    );
  };
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;

// Where the Markdown headings outside fenced code end: a heading renders as its own
// block, so a phrase cannot run from it into the next line.
function headingLineEnds(text: string): Set<number> {
  const ends = new Set<number>();
  // The open fence's marker, empty outside fenced code.
  let fence = "";
  let start = 0;
  for (const line of text.split("\n")) {
    const opener = FENCE.exec(line)?.[1];
    if (fence !== "") {
      if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length) {
        fence = "";
      }
    } else if (opener !== undefined) {
      fence = opener;
    } else if (HEADING.test(line)) {
      ends.add(start + line.length);
    }
    start += line.length + 1;
  }
  return ends;
}

// Where a phrase sits in `text` at or after `from` as whole words, by the rule single
// words follow: "JSON" is a word in "JSONSchema". `searched` is `text` folded in place.
function findPhrase(text: string, searched: string, pattern: RegExp, from = 0): SearchRange | null {
  pattern.lastIndex = from;
  const endsWordAt = makeWordEndCheck(text);
  let headingEnds: Set<number> | undefined;
  const crossesHeading = (start: number, end: number) => {
    for (let index = text.indexOf("\n", start); index !== -1 && index < end; ) {
      if ((headingEnds ??= headingLineEnds(text)).has(index)) return true;
      index = text.indexOf("\n", index + 1);
    }
    return false;
  };
  for (let match = pattern.exec(searched); match !== null; match = pattern.exec(searched)) {
    const end = match.index + match[0].length;
    if (startsWordAt(text, match.index) && endsWordAt(end) && !crossesHeading(match.index, end)) {
      return { start: match.index, end };
    }
    // A whole character on: from an emoji's second half the pattern finds this match again.
    pattern.lastIndex = match.index + (searched.codePointAt(match.index)! > 0xffff ? 2 : 1);
  }
  return null;
}

// A commit SHA or UUID part: seven or more hex characters with a digit.
const HEX_ID = /^(?=[a-f]*\d)[0-9a-f]{7,}$/i;

function makeInteriorHexHitCheck(text: string) {
  // The letters-and-digits run around the hit, kept for later hits in the
  // same run: rescanning it per hit is quadratic in a long run ("0000" in a
  // hex dump).
  let run = { start: 0, end: -1, hex: false };
  return (index: number, hitEnd: number) => {
    if (hitEnd > run.end) {
      let start = index;
      while (start > 0 && ALPHANUMERIC.test(text[start - 1]!)) start--;
      let end = hitEnd;
      while (end < text.length && ALPHANUMERIC.test(text[end]!)) end++;
      run = { start, end, hex: HEX_ID.test(text.slice(start, end)) };
    }
    return run.hex && run.start < index;
  };
}

// Every place `token` starts in `searched`, as `indexOf` finds them; a pattern also
// finds a token with decomposed accents inside it.
function* tokenHits(searched: string, token: string | RegExp): Generator<SearchRange> {
  if (typeof token === "string") {
    for (let index = searched.indexOf(token); index !== -1; ) {
      yield { start: index, end: index + token.length };
      index = searched.indexOf(token, index + 1);
    }
    return;
  }
  token.lastIndex = 0;
  for (let match = token.exec(searched); match !== null; match = token.exec(searched)) {
    yield { start: match.index, end: match.index + match[0].length };
    token.lastIndex = match.index + (searched.codePointAt(match.index)! > 0xffff ? 2 : 1);
  }
}

// Where `token` best sits in `folded`, a fold of `text`: every place it is a
// whole word, else a word start, else inside a word. Hits past the start of a
// hex ID do not count ("cafe" in "7cafe52bb8"), though a pasted SHA prefix
// does.
function findMessageToken(
  text: string,
  folded: string,
  token: string | RegExp,
  firstOnly: boolean,
): { readonly at: ReadonlyArray<number>; readonly quality: number } | null {
  let quality = 0;
  let at: number[] = [];
  const isInteriorHexHit = makeInteriorHexHitCheck(text);
  const endsWordAt = makeWordEndCheck(text);
  for (const { start: index, end } of tokenHits(folded, token)) {
    if (isInteriorHexHit(index, end)) continue;
    const found = !startsWordAt(text, index) ? MID_WORD : endsWordAt(end) ? 1 : MESSAGE_PREFIX;
    if (found > quality) {
      quality = found;
      at = [index];
      if (firstOnly && quality === 1) return { at, quality };
    } else if (!firstOnly && found === quality) {
      at.push(index);
    }
  }
  return at.length === 0 ? null : { at, quality };
}

export interface MessageMatch {
  /**
   * 1 when every searched word is a whole word, MESSAGE_PREFIX when one only
   * starts a word ("mode" in "model"), MID_WORD when one only appears inside
   * words, plus MESSAGE_PHRASE_BONUS when the words are written together as
   * typed, else MESSAGE_NEAR_BONUS when they sit within a row's width.
   */
  readonly quality: number;
  /** Where a snippet should start to show the match. */
  readonly offset: number;
}

/**
 * Grades messages against a query, so message hits rank like titles: null
 * when a token is missing or a short one never starts a word ("fts" in
 * "drafts"). Case and accents are ignored, as in the server's index. The
 * query is prepared once, since the server grades thousands of hits for it.
 */
export function messageMatcher(query: string): (text: string) => MessageMatch | null {
  const { long, short, words, exact } = messageSearchTokens(query);
  const tokens = [...long, ...short].map((token) => {
    const folded = stripCombiningAccents(foldInPlace(token));
    return {
      token,
      folded,
      accented: new RegExp(accentedWordPattern(folded, true), "gu"),
      nonAscii: NON_ASCII.test(token),
      mustStartWord: Array.from(token).length < MESSAGE_WORD_START_LENGTH,
      // Too short to search, so it only narrows: grading by it would reorder
      // results on each keystroke while the next word is typed ("nvme s").
      grades: long.includes(token),
    };
  });
  const findTogether = messagePhraseFinder(query);
  return (text) => {
    const plain = lowerInPlace(text);
    let folded: string | null = null;
    let quality = 1;
    const positions: Array<ReadonlyArray<number>> = [];
    let decomposed: boolean | undefined;
    for (const {
      token,
      folded: foldedToken,
      accented,
      nonAscii,
      mustStartWord,
      grades,
    } of tokens) {
      let found = findMessageToken(text, plain, token, tokens.length === 1);
      // Accents typed or left out: "cafe" finds "Café", also after "cafeteria".
      if (found?.quality !== 1 && foldedToken.length > 0 && (nonAscii || NON_ASCII.test(text))) {
        const foldedFound = findMessageToken(
          text,
          (folded ??= foldInPlace(text)),
          // oxlint-disable-next-line eslint/no-cond-assign -- memoizes the decomposed-accent or kana-voicing-mark test per text, the first time a token needs it, like the folded text on the line above
          (decomposed ??= DROPPED_ACCENT.test(text) || KANA_VOICING_MARK.test(text))
            ? accented
            : foldedToken,
          tokens.length === 1,
        );
        if (foldedFound !== null && (found === null || foldedFound.quality >= found.quality)) {
          found = foldedFound;
        }
      }
      if (found === null) return null;
      if (found.quality === MID_WORD && mustStartWord) return null;
      if (grades) quality = Math.min(quality, found.quality);
      positions.push(found.at);
    }
    // Written together as typed: the snippet starts there.
    const together = findTogether(text, plain, () => (folded ??= foldInPlace(text)));
    if (together !== null) {
      return { quality: quality + MESSAGE_PHRASE_BONUS, offset: together.start };
    }
    // An exact query matches only written together; a single word must be whole.
    if (exact && (words.length > 1 || quality < 1)) return null;
    // Else the shortest stretch that holds every word: the snippet starts
    // there, so it shows them all, and words close together rank above words
    // far apart ("lakebed perf"). A short filter word far from the rest would
    // push the highlighted words out of the snippet, so then it starts at them.
    const near = shortestSpan(positions);
    return {
      quality:
        long.length > 1 && near.length <= MESSAGE_NEAR_SPAN
          ? quality + MESSAGE_NEAR_BONUS
          : quality,
      offset:
        short.length > 0 && long.length > 0 && near.length > MESSAGE_NEAR_SPAN
          ? shortestSpan(positions.slice(0, long.length)).start
          : near.start,
    };
  };
}

// The shortest stretch of text holding one place of each word, from each
// word's places in order.
function shortestSpan(places: ReadonlyArray<ReadonlyArray<number>>): {
  readonly start: number;
  readonly length: number;
} {
  if (places.length > 0 && places.every((at) => at.length === 1)) {
    let start = Infinity;
    let end = -Infinity;
    for (const at of places) {
      start = Math.min(start, at[0]!);
      end = Math.max(end, at[0]!);
    }
    return { start, length: end - start };
  }
  const hits = places
    .flatMap((at, word) => at.map((index) => ({ index, word })))
    .sort((left, right) => left.index - right.index);
  const counts = places.map(() => 0);
  let covered = 0;
  let best = { start: hits[0]?.index ?? 0, length: Number.POSITIVE_INFINITY };
  let left = 0;
  for (const hit of hits) {
    counts[hit.word] = (counts[hit.word] ?? 0) + 1;
    if (counts[hit.word] === 1) covered++;
    while (covered === places.length) {
      const first = hits[left]!;
      if (hit.index - first.index < best.length) {
        best = { start: first.index, length: hit.index - first.index };
      }
      counts[first.word] = (counts[first.word] ?? 1) - 1;
      if (counts[first.word] === 0) covered--;
      left++;
    }
  }
  return best;
}

/** Use the same order when merging devices as when selecting a server's top matches. */
export function compareMessageMatches(
  a: OrchestrationThreadSearchMatch,
  b: OrchestrationThreadSearchMatch,
) {
  return (
    (b.quality ?? 1) - (a.quality ?? 1) ||
    Number(b.source === "user") - Number(a.source === "user") ||
    (b.hits ?? 0) - (a.hits ?? 0) ||
    (b.messageCreatedAt ?? "").localeCompare(a.messageCreatedAt ?? "")
  );
}
