/** The upstream files that Not Codex changes. A short list keeps the next import easy to merge. */
export interface HookGroup {
  readonly reason: string;
  readonly files: readonly string[];
}

export function compareWithHooks(
  changed: readonly string[],
  groups: readonly HookGroup[],
  generated: readonly string[] = [],
): string[] {
  const listed = groups.flatMap(({ files }) => files);
  const known = new Set(listed);
  const actual = new Set(changed);
  return [
    ...listed
      .filter((file, index) => listed.indexOf(file) !== index)
      .map((file) => `${file} is listed twice in scripts/upstream/hooks.json`),
    ...changed
      .filter((file) => !known.has(file))
      .map((file) =>
        generated.includes(file)
          ? `${file} is written by the import. Do not edit it`
          : `${file} is an upstream file that hooks.json does not list. Put our code in our own file, or list it with a reason`,
      ),
    ...[...known]
      .filter((file) => !actual.has(file))
      .map((file) => `${file} is in hooks.json, but it does not differ from upstream. Remove it`),
  ];
}
