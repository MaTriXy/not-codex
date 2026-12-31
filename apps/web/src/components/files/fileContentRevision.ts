import { fileContentRevision } from "@notcodex/shared/fileContentRevision";

export function projectFileCacheKey(cwd: string, relativePath: string, contents: string): string {
  return `${cwd}:${relativePath}:${fileContentRevision(contents)}`;
}
