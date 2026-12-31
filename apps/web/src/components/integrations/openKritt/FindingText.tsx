// oxlint-disable react/no-array-index-key -- The parts of one text never change their order, and the same line can come twice.
import { cn } from "../../../lib/utils";
import { findingBlocks } from "./findingText.logic";

/** Shows untrusted text with paragraphs, lists and code, and nothing that a person can click. */
export function FindingText({ value }: { readonly value: string }) {
  return (
    <div dir="auto" className="space-y-2 text-sm wrap-anywhere">
      {findingBlocks(value).map((block, index) => {
        if (block.kind === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List
              key={index}
              className={cn("space-y-1 ps-5", block.ordered ? "list-decimal" : "list-disc")}
            >
              {block.items.map((item, place) => (
                <li key={place}>
                  <InlineCode text={item} />
                </li>
              ))}
            </List>
          );
        }
        return block.kind === "code" ? (
          <pre
            key={index}
            dir="ltr"
            className="overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap"
          >
            {block.text}
          </pre>
        ) : (
          <p key={index} className="whitespace-pre-wrap">
            <InlineCode text={block.text} />
          </p>
        );
      })}
    </div>
  );
}

function InlineCode({ text }: { readonly text: string }) {
  const parts = text.split("`");
  // A last mark without a partner is only a character.
  if (parts.length % 2 === 0) parts.splice(-2, 2, parts.slice(-2).join("`"));
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <code key={index} className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
        {part}
      </code>
    ) : (
      part
    ),
  );
}
