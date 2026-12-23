import { describe, expect, it } from "vite-plus/test";

import {
  restoreFileCommentAnnotations,
  formatFileCommentRange,
  normalizeFileCommentRange,
  remapFileCommentAnnotations,
} from "./fileCommentAnnotations";
import { buildFileReviewComment } from "../../reviewCommentContext";
import { isMarkdownPreviewFile, setMarkdownTaskChecked } from "./filePreviewMode";

describe("file comment annotations", () => {
  const file = "lib/config.ts";
  const contents = "old\rfirst\r\nsecond\nlast";
  const comment = buildFileReviewComment({
    id: "one",
    filePath: file,
    startLine: 2,
    endLine: 3,
    text: "Check the bounds",
    contents,
  });

  it("restores comments grouped on the same line when returning to a thread", () => {
    expect(comment.diff).toBe("first\nsecond");
    const annotations = restoreFileCommentAnnotations(
      [comment, { ...comment, id: "two", startIndex: 2, diff: "second" }],
      file,
      "new\nfirst\nsecond\nlast",
    );
    expect(annotations).toMatchObject([
      {
        lineNumber: 3,
        metadata: {
          entries: [
            { id: "one", kind: "comment", startLine: 2, endLine: 3, text: comment.text },
            { id: "two", startLine: 3, endLine: 3 },
          ],
        },
      },
    ]);
  });

  it("hides changed, missing, removed and unrelated file comments", () => {
    expect(restoreFileCommentAnnotations([comment], file, "old\nfirst\nnew")).toEqual([]);
    expect(restoreFileCommentAnnotations([comment], file, "old\nfirst")).toEqual([]);
    expect(restoreFileCommentAnnotations([], file, contents)).toEqual([]);
    expect(restoreFileCommentAnnotations([comment], "other.ts", contents)).toEqual([]);
    expect(
      restoreFileCommentAnnotations(
        [
          { ...comment, sectionId: "diff" },
          { ...comment, text: "" },
          { ...comment, endIndex: 9, diff: "first\nsecond\nlast" },
        ],
        file,
        contents,
      ),
    ).toEqual([]);
  });

  it("normalizes and formats selected line ranges", () => {
    expect(normalizeFileCommentRange({ start: 16, end: 7 })).toEqual({
      startLine: 7,
      endLine: 16,
    });
    expect(formatFileCommentRange(7, 7)).toBe("L7");
    expect(formatFileCommentRange(7, 16)).toBe("L7 to L16");
  });

  it("keeps an annotation range attached when Pierre remaps its anchor line", () => {
    expect(
      remapFileCommentAnnotations([
        {
          lineNumber: 20,
          metadata: {
            entries: [
              {
                id: "comment-1",
                kind: "comment",
                startLine: 7,
                endLine: 16,
                text: "Keep this guarded.",
              },
            ],
          },
        },
      ]),
    ).toEqual([
      {
        lineNumber: 20,
        metadata: {
          entries: [
            {
              id: "comment-1",
              kind: "comment",
              startLine: 11,
              endLine: 20,
              text: "Keep this guarded.",
            },
          ],
        },
      },
    ]);
  });
});

describe("isMarkdownPreviewFile", () => {
  it("recognizes markdown and MDX files case-insensitively", () => {
    expect(isMarkdownPreviewFile("README.md")).toBe(true);
    expect(isMarkdownPreviewFile("docs/guide.MDX")).toBe(true);
  });

  it("does not treat other text files as markdown", () => {
    expect(isMarkdownPreviewFile("docs/guide.txt")).toBe(false);
    expect(isMarkdownPreviewFile("docs/markdown.ts")).toBe(false);
  });
});

describe("setMarkdownTaskChecked", () => {
  const markdown = "- [ ] First\n- [x] Second\n";

  it("checks and unchecks the task marker at the supplied offset", () => {
    expect(setMarkdownTaskChecked(markdown, 2, true)).toBe("- [x] First\n- [x] Second\n");
    expect(setMarkdownTaskChecked(markdown, 14, false)).toBe("- [ ] First\n- [ ] Second\n");
    expect(setMarkdownTaskChecked("1. [X] Ordered\n", 3, false)).toBe("1. [ ] Ordered\n");
  });

  it("leaves the document unchanged for a stale or invalid marker offset", () => {
    expect(setMarkdownTaskChecked(markdown, 0, true)).toBe(markdown);
    expect(setMarkdownTaskChecked(markdown, 200, true)).toBe(markdown);
  });
});
