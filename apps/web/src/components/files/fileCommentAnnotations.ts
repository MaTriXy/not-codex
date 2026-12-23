import type { LineAnnotation, SelectedLineRange } from "@pierre/diffs";
import { fileReviewLines, type ReviewCommentContext } from "../../reviewCommentContext";

export interface FileCommentAnnotationEntry {
  id: string;
  kind: "draft" | "comment";
  startLine: number;
  endLine: number;
  text: string;
}

export interface FileCommentAnnotationGroup {
  entries: FileCommentAnnotationEntry[];
}

export type FileCommentLineAnnotation = LineAnnotation<FileCommentAnnotationGroup>;

let fileCommentSequence = 0;

export function nextFileCommentId(): string {
  fileCommentSequence += 1;
  return `file-comment-${Date.now()}-${fileCommentSequence}`;
}

export function normalizeFileCommentRange(range: SelectedLineRange): {
  startLine: number;
  endLine: number;
} {
  return {
    startLine: Math.min(range.start, range.end),
    endLine: Math.max(range.start, range.end),
  };
}

export function formatFileCommentRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `L${startLine}` : `L${startLine} to L${endLine}`;
}

export function remapFileCommentAnnotations(
  annotations: ReadonlyArray<FileCommentLineAnnotation>,
): FileCommentLineAnnotation[] {
  return annotations.map((annotation) => ({
    ...annotation,
    metadata: {
      entries: annotation.metadata.entries.map((entry) => {
        const lineCount = entry.endLine - entry.startLine;
        return {
          ...entry,
          endLine: annotation.lineNumber,
          startLine: Math.max(1, annotation.lineNumber - lineCount),
        };
      }),
    },
  }));
}

/** Rebuild the current thread's file annotations from the unsent prompt.
 * A refreshed file may no longer contain the quoted code. */
export function restoreFileCommentAnnotations(
  comments: readonly ReviewCommentContext[],
  path: string,
  contents: string,
  draft?: FileCommentAnnotationEntry,
): FileCommentLineAnnotation[] {
  const grouped = new Map<number, FileCommentAnnotationEntry[]>();
  const add = (entry: FileCommentAnnotationEntry) => {
    const group = grouped.get(entry.endLine);
    if (group) group.push(entry);
    else grouped.set(entry.endLine, [entry]);
  };
  let lines: string[] | undefined;
  for (const comment of comments) {
    if (comment.sectionId !== `file:${path}` || comment.filePath !== path || !comment.text.trim())
      continue;
    const { startIndex, endIndex } = comment;
    lines ??= fileReviewLines(contents);
    if (
      startIndex < 0 ||
      endIndex < startIndex ||
      endIndex >= lines.length ||
      lines.slice(startIndex, endIndex + 1).join("\n") !== comment.diff.replaceAll("\r\n", "\n")
    )
      continue;
    add({
      id: comment.id,
      kind: "comment",
      startLine: startIndex + 1,
      endLine: endIndex + 1,
      text: comment.text,
    });
  }
  if (draft && draft.endLine <= (lines ?? fileReviewLines(contents, draft.endLine)).length)
    add(draft);
  return Array.from(grouped, ([lineNumber, entries]) => ({ lineNumber, metadata: { entries } }));
}
