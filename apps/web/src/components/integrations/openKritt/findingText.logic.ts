/**
 * A finding is text that a model wrote about code that can be hostile. Only these three blocks are
 * known. There is no link, image or HTML, so everything else shows as the text that it is.
 */
export type FindingBlock =
  | { readonly kind: "paragraph" | "code"; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: ReadonlyArray<string> };

const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}\d{1,3}[.)]\s+(.*)$/;
const FENCE = /^\s{0,3}(?:```|~~~)/;

export function findingBlocks(value: string): ReadonlyArray<FindingBlock> {
  const lines = value.split(/\r\n|\r|\n/);
  const blocks: Array<FindingBlock> = [];
  let paragraph: Array<string> = [];
  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  /** Takes lines from `index` while `read` gives a value, and returns these values. */
  let index = 0;
  const take = (read: (line: string) => string | undefined) => {
    const taken: Array<string> = [];
    for (; index < lines.length; index += 1) {
      const next = read(lines[index] ?? "");
      if (next === undefined) break;
      taken.push(next);
    }
    return taken;
  };
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const pattern = BULLET.test(line) ? BULLET : ORDERED.test(line) ? ORDERED : null;
    if (FENCE.test(line)) {
      endParagraph();
      index += 1;
      const code = take((next) => (FENCE.test(next) ? undefined : next));
      index += 1;
      blocks.push({ kind: "code", text: code.join("\n") });
    } else if (pattern !== null) {
      endParagraph();
      const items = take((next) => pattern.exec(next)?.[1]?.trim());
      blocks.push({ kind: "list", ordered: pattern === ORDERED, items });
    } else {
      if (line.trim() === "") endParagraph();
      else paragraph.push(line);
      index += 1;
    }
  }
  endParagraph();
  return blocks;
}
