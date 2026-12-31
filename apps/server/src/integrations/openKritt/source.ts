const REPO_PART = /^[A-Za-z0-9_.-]+$/;

function repoFromParts(owner: string, repository: string): string {
  const repo = repository.replace(/\.git$/i, "");
  if (!REPO_PART.test(owner) || !REPO_PART.test(repo) || owner.length === 0 || repo.length === 0) {
    throw new Error("Invalid Open Kritt repository owner/repository.");
  }
  return `${owner}/${repo}`;
}

export function validateOpenKrittRemoteIdentity(remote: string): { readonly repoFull: string } {
  if (remote.trim() !== remote || remote.includes(" "))
    throw new Error("Invalid repository remote.");
  if (remote.includes("?") || remote.includes("#"))
    throw new Error("Repository remotes cannot contain query strings or fragments.");
  let owner: string | undefined;
  let repository: string | undefined;
  if (remote.startsWith("git@github.com:")) {
    [owner, repository] = remote.slice("git@github.com:".length).split("/", 2);
  } else if (remote.startsWith("ssh://git@github.com/")) {
    const parsed = new URL(remote);
    if (parsed.username !== "git" || parsed.hostname !== "github.com" || parsed.password !== "")
      throw new Error("Unsupported GitHub SSH remote.");
    [owner, repository] = parsed.pathname.replace(/^\//, "").split("/", 2);
  } else if (remote.startsWith("https://")) {
    const parsed = new URL(remote);
    if (
      parsed.hostname !== "github.com" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname.split("/").filter(Boolean).length !== 2
    ) {
      throw new Error("Unsupported or credential-bearing GitHub remote.");
    }
    [owner, repository] = parsed.pathname.replace(/^\//, "").split("/", 2);
  } else {
    throw new Error("Open Kritt accepts only canonical GitHub HTTPS, SSH, or SCP remotes.");
  }
  if (owner === undefined || repository === undefined || remote.includes("//open-kritt")) {
    throw new Error("Malformed GitHub repository remote.");
  }
  return { repoFull: repoFromParts(owner, repository) };
}
