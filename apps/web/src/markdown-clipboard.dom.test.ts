// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";
import {
  chatMarkdownClipboardPayload,
  serializeRenderedMarkdownFragment,
} from "./markdown-clipboard";

function fragment(html: string) {
  const element = document.createElement("div");
  element.innerHTML = html;
  return element;
}

describe("copying rendered chat markdown", () => {
  it("copies a template card without its action", () => {
    expect(
      serializeRenderedMarkdownFragment(
        fragment(
          '<div data-markdown-copy="Hello World (Document template)">Hello World<button>Use template</button></div>',
        ),
      ),
    ).toBe("Hello World (Document template)");
  });
  it.each([
    ["<b>a</b><strong>b</strong>", "**ab**"],
    ["<em>a</em><button>Copy</button><i>b</i>", "*ab*"],
    ["<del> a </del><s>b</s>", "~~a b~~"],
    ["<code>a</code><code>b</code>", "`ab`"],
    ["<strong><em>a</em></strong><b><i>b</i></b>", "***ab***"],
    ["<b>a</b> <b>b</b>", "**a** **b**"],
    ['<b>a</b><b data-markdown-copy="raw">unused</b><b>b</b>', "**a**raw**b**"],
    ["<em>first<br><br>last</em>", "*first*\n\n*last*"],
    ["<em>first</em><code>last</code>", "*first*`last`"],
    [
      '<strong>name</strong><strong><a href="https://example.org">link</a></strong>',
      "**name[link](https://example.org)**",
    ],
    [
      '<p>See <a href="https://example.org">https://example.org</a><em>now</em></p>',
      "See [https://example.org](https://example.org)*now*",
    ],
  ])("groups adjacent formatting in %s", (html, expected) => {
    expect(serializeRenderedMarkdownFragment(fragment(html))).toBe(expected);
  });
  it("drops footnote return arrows from plain and rich copies", () => {
    const content = fragment('<p>Note <a data-footnote-backref href="#ref">↩</a></p>');
    document.body.append(content);
    const range = document.createRange();
    const selection = window.getSelection()!;
    try {
      range.selectNodeContents(content);
      selection.addRange(range);
      const copy = chatMarkdownClipboardPayload(selection);
      expect(copy?.text).toBe("Note");
      expect(copy?.html).toContain("Note");
      expect(copy?.html).not.toContain("↩");
    } finally {
      selection.removeAllRanges();
      content.remove();
    }
  });
});
