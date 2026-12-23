import type {
  OrchestrationCheckpointFile,
  OrchestrationCheckpointWorkspace,
} from "@notcodex/contracts";
import type { CapturedRepository } from "../vcs/VcsDriver.ts";

// A gitlink change belongs to the parent. Files below it belong to the
// deepest captured child. Preserve spaces, case and Git's slash separators.
export function filesByRepository(
  repositories: ReadonlyArray<CapturedRepository>,
  files: ReadonlyArray<OrchestrationCheckpointFile>,
) {
  const groups = new Map<string, OrchestrationCheckpointFile[]>();
  for (const repository of repositories) groups.set(repository.path, []);
  if (groups.size === 0) return groups;
  for (const file of files) {
    for (let i = file.path.lastIndexOf("/"); i > 0; i = file.path.lastIndexOf("/", i - 1)) {
      const group = groups.get(file.path.slice(0, i));
      if (!group) continue;
      group.push({ ...file, path: file.path.slice(i + 1) });
      break;
    }
  }
  return groups;
}

export function checkpointWorkspace(
  cwd: string,
  repositories: ReadonlyArray<CapturedRepository>,
  files: ReadonlyArray<OrchestrationCheckpointFile>,
): OrchestrationCheckpointWorkspace {
  const groups = filesByRepository(repositories, files);
  return {
    cwd,
    repositories: repositories.map((repository) => {
      const group = groups.get(repository.path) ?? [];
      let additions = 0;
      let deletions = 0;
      for (const file of group) {
        additions += file.additions;
        deletions += file.deletions;
      }
      return { ...repository, filesTotal: { count: group.length, additions, deletions } };
    }),
  };
}
