import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";
import { CHECKPOINT_REFS_PREFIX } from "../checkpointing/Utils.ts";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/unstable/process";

import {
  CheckpointRef,
  GitCommandError,
  VcsProcessExitError,
  type VcsError,
  type VcsSwitchRefInput,
  type VcsSwitchRefResult,
  type VcsCreateRefInput,
  type VcsCreateRefResult,
  type VcsCreateWorktreeInput,
  type VcsCreateWorktreeResult,
  type ReviewDiffPreviewInput,
  type ReviewDiffPreviewResult,
  type VcsInitInput,
  type VcsListRefsInput,
  type VcsListRefsResult,
  type VcsPullResult,
  type VcsRemoveWorktreeInput,
  type VcsStatusInput,
  type VcsStatusResult,
} from "@notcodex/contracts";
import { makeCheckpointIndexScratch } from "./CheckpointIndexScratch.ts";
import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";
import * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

// Agent worktree tools can inspect a checkout or create a local branch
// without authorizing repository commands. Other Git callers retain their policy.
export const SuppressRepositoryCommands = Context.Reference<boolean>(
  "notcodex/vcs/SuppressRepositoryCommands",
  { defaultValue: () => false },
);

export interface ExecuteGitInput {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowNonZeroExit?: boolean;
  readonly timeoutMs?: number | null;
  readonly maxOutputBytes?: number;
  readonly appendTruncationMarker?: boolean;
  readonly progress?: ExecuteGitProgress;
}

export interface ExecuteGitResult {
  readonly exitCode: ChildProcessSpawner.ExitCode;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export interface GitStatusDetails {
  isRepo: boolean;
  sourceControlProvider?: VcsStatusResult["sourceControlProvider"];
  hasOriginRemote: boolean;
  isDefaultBranch: boolean;
  branch: string | null;
  upstreamRef: string | null;
  hasWorkingTreeChanges: boolean;
  workingTree: VcsStatusResult["workingTree"];
  hasUpstream: boolean;
  aheadCount: number;
  behindCount: number;
  aheadOfDefaultCount: number;
}

export interface GitRemoteStatusDetails {
  isRepo: boolean;
  isDefaultBranch: boolean;
  branch: string | null;
  upstreamRef: string | null;
  hasUpstream: boolean;
  aheadCount: number;
  behindCount: number;
  aheadOfDefaultCount: number;
}

export interface GitPreparedCommitContext {
  stagedSummary: string;
  stagedPatch: string;
}

export interface ExecuteGitProgress {
  readonly onStdoutLine?: (line: string) => Effect.Effect<void, never>;
  readonly onStderrLine?: (line: string) => Effect.Effect<void, never>;
  readonly onHookStarted?: (hookName: string) => Effect.Effect<void, never>;
  readonly onHookFinished?: (input: {
    hookName: string;
    exitCode: number | null;
    durationMs: number | null;
  }) => Effect.Effect<void, never>;
}

export interface GitCommitProgress {
  readonly onOutputLine?: (input: {
    stream: "stdout" | "stderr";
    text: string;
  }) => Effect.Effect<void, never>;
  readonly onHookStarted?: (hookName: string) => Effect.Effect<void, never>;
  readonly onHookFinished?: (input: {
    hookName: string;
    exitCode: number | null;
    durationMs: number | null;
  }) => Effect.Effect<void, never>;
}

export interface GitCommitOptions {
  readonly timeoutMs?: number;
  readonly progress?: GitCommitProgress;
}

export interface GitPushResult {
  status: "pushed" | "skipped_up_to_date";
  branch: string;
  upstreamBranch?: string | undefined;
  setUpstream?: boolean | undefined;
}

export interface GitRangeContext {
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
}

export interface GitRenameBranchInput {
  cwd: string;
  oldBranch: string;
  newBranch: string;
}

export interface GitRenameBranchResult {
  branch: string;
}

export interface GitFetchPullRequestBranchInput {
  cwd: string;
  prNumber: number;
  branch: string;
}

export interface GitEnsureRemoteInput {
  cwd: string;
  preferredName: string;
  url: string;
}

export interface GitFetchRemoteBranchInput {
  cwd: string;
  remoteName: string;
  remoteBranch: string;
  localBranch: string;
}

export interface GitFetchRemoteTrackingBranchInput {
  cwd: string;
  remoteName: string;
  remoteBranch: string;
}

export interface GitFetchRemoteInput {
  cwd: string;
  remoteName: string;
}

export interface GitRemoteExistsInput {
  cwd: string;
  remoteName: string;
}

export interface GitResolveRemoteTrackingCommitInput {
  cwd: string;
  refName: string;
  fallbackRemoteName: string;
}

export interface GitResolveRemoteTrackingCommitResult {
  commitSha: string;
  remoteRefName: string;
}

export interface GitSetBranchUpstreamInput {
  cwd: string;
  branch: string;
  remoteName: string;
  remoteBranch: string;
}

export interface GitRemoteStatusOptions {
  readonly refreshUpstream?: boolean;
}

export class GitVcsDriver extends Context.Service<
  GitVcsDriver,
  {
    readonly execute: (input: ExecuteGitInput) => Effect.Effect<ExecuteGitResult, GitCommandError>;
    readonly status: (input: VcsStatusInput) => Effect.Effect<VcsStatusResult, GitCommandError>;
    readonly statusDetails: (cwd: string) => Effect.Effect<GitStatusDetails, GitCommandError>;
    readonly statusDetailsLocal: (cwd: string) => Effect.Effect<GitStatusDetails, GitCommandError>;
    readonly statusDetailsRemote: (
      cwd: string,
      options?: GitRemoteStatusOptions,
    ) => Effect.Effect<GitRemoteStatusDetails, GitCommandError>;
    readonly prepareCommitContext: (
      cwd: string,
      filePaths?: readonly string[],
    ) => Effect.Effect<GitPreparedCommitContext | null, GitCommandError>;
    readonly commit: (
      cwd: string,
      subject: string,
      body: string,
      options?: GitCommitOptions,
    ) => Effect.Effect<{ commitSha: string }, GitCommandError>;
    readonly pushCurrentBranch: (
      cwd: string,
      fallbackBranch: string | null,
      options?: { readonly remoteName?: string | null },
    ) => Effect.Effect<GitPushResult, GitCommandError>;
    readonly readRangeContext: (
      cwd: string,
      baseRef: string,
    ) => Effect.Effect<GitRangeContext, GitCommandError>;
    readonly getReviewDiffPreview: (
      input: ReviewDiffPreviewInput,
    ) => Effect.Effect<ReviewDiffPreviewResult, GitCommandError>;
    readonly readConfigValue: (
      cwd: string,
      key: string,
    ) => Effect.Effect<string | null, GitCommandError>;
    readonly listRefs: (
      input: VcsListRefsInput,
    ) => Effect.Effect<VcsListRefsResult, GitCommandError>;
    readonly pullCurrentBranch: (cwd: string) => Effect.Effect<VcsPullResult, GitCommandError>;
    readonly createWorktree: (
      input: VcsCreateWorktreeInput,
    ) => Effect.Effect<VcsCreateWorktreeResult, GitCommandError>;
    readonly fetchPullRequestBranch: (
      input: GitFetchPullRequestBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly ensureRemote: (input: GitEnsureRemoteInput) => Effect.Effect<string, GitCommandError>;
    readonly resolvePrimaryRemoteName: (cwd: string) => Effect.Effect<string, GitCommandError>;
    readonly resolveDefaultBranchName: (
      cwd: string,
      remoteName: string,
    ) => Effect.Effect<string | null, GitCommandError>;
    readonly fetchRemote: (input: GitFetchRemoteInput) => Effect.Effect<void, GitCommandError>;
    readonly remoteExists: (input: GitRemoteExistsInput) => Effect.Effect<boolean, GitCommandError>;
    readonly resolveRemoteTrackingCommit: (
      input: GitResolveRemoteTrackingCommitInput,
    ) => Effect.Effect<GitResolveRemoteTrackingCommitResult, GitCommandError>;
    readonly fetchRemoteBranch: (
      input: GitFetchRemoteBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly fetchRemoteTrackingBranch: (
      input: GitFetchRemoteTrackingBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly setBranchUpstream: (
      input: GitSetBranchUpstreamInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly removeWorktree: (
      input: VcsRemoveWorktreeInput,
    ) => Effect.Effect<void, GitCommandError>;
    /** Forgets only the missing target and, if supplied, its missing branch checkout. */
    readonly pruneWorktrees: (input: {
      readonly cwd: string;
      readonly path: string;
      readonly branch?: string;
    }) => Effect.Effect<void, GitCommandError>;
    readonly renameBranch: (
      input: GitRenameBranchInput,
    ) => Effect.Effect<GitRenameBranchResult, GitCommandError>;
    readonly createRef: (
      input: VcsCreateRefInput,
    ) => Effect.Effect<VcsCreateRefResult, GitCommandError>;
    readonly switchRef: (
      input: VcsSwitchRefInput,
    ) => Effect.Effect<VcsSwitchRefResult, GitCommandError>;
    readonly initRepo: (input: VcsInitInput) => Effect.Effect<void, GitCommandError>;
    readonly listLocalBranchNames: (cwd: string) => Effect.Effect<string[], GitCommandError>;
  }
>()("notcodex/vcs/GitVcsDriver") {}

const WORKSPACE_FILES_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const GIT_CHECK_IGNORE_MAX_STDIN_BYTES = 256 * 1024;
const CHECKPOINT_DIFF_MAX_OUTPUT_BYTES = 10_000_000;
const WORKSPACE_GIT_HARDENED_CONFIG_ARGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
] as const;

const nowFreshness = Effect.fn("GitVcsDriver.nowFreshness")(function* () {
  const now = yield* DateTime.now;
  return {
    source: "live-local" as const,
    observedAt: now,
    expiresAt: Option.none(),
  };
});

function splitNullSeparatedPaths(input: string, truncated: boolean): string[] {
  const parts = input.split("\0");
  if (parts.length === 0) return [];

  if (truncated && parts[parts.length - 1]?.length) {
    parts.pop();
  }

  return parts.filter((value) => value.length > 0);
}

function chunkPathsForGitCheckIgnore(relativePaths: ReadonlyArray<string>): string[][] {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let chunkBytes = 0;

  for (const relativePath of relativePaths) {
    const relativePathBytes = Buffer.byteLength(relativePath) + 1;
    if (chunk.length > 0 && chunkBytes + relativePathBytes > GIT_CHECK_IGNORE_MAX_STDIN_BYTES) {
      chunks.push(chunk);
      chunk = [];
      chunkBytes = 0;
    }

    chunk.push(relativePath);
    chunkBytes += relativePathBytes;

    if (chunkBytes >= GIT_CHECK_IGNORE_MAX_STDIN_BYTES) {
      chunks.push(chunk);
      chunk = [];
      chunkBytes = 0;
    }
  }

  if (chunk.length > 0) {
    chunks.push(chunk);
  }

  return chunks;
}

function parseGitRemoteVerboseOutput(
  output: string,
): Map<string, { url?: string; pushUrl?: string }> {
  const remotes = new Map<string, { url?: string; pushUrl?: string }>();
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(trimmed);
    if (!match) {
      continue;
    }

    const name = match[1];
    const url = match[2];
    const direction = match[3];
    if (!name || !url || !direction) {
      continue;
    }
    const remote = remotes.get(name) ?? {};
    if (direction === "fetch") {
      remote.url = url;
    } else {
      remote.pushUrl = url;
    }
    remotes.set(name, remote);
  }
  return remotes;
}

const gitCommand = (
  process: VcsProcess.VcsProcess["Service"],
  operation: string,
  cwd: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly stdin?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly allowNonZeroExit?: boolean;
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
    readonly appendTruncationMarker?: boolean;
  },
) =>
  process.run({
    operation,
    command: "git",
    args: ["-C", cwd, ...args],
    cwd,
    spawnCwd: globalThis.process.cwd(),
    ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}),
    ...(options?.env !== undefined ? { env: options.env } : {}),
    ...(options?.allowNonZeroExit !== undefined
      ? { allowNonZeroExit: options.allowNonZeroExit }
      : {}),
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    ...(options?.appendTruncationMarker !== undefined
      ? { appendTruncationMarker: options.appendTruncationMarker }
      : {}),
  });

export const makeVcsDriverShape = Effect.fn("makeGitVcsDriverShape")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const capabilities = {
    kind: "git" as const,
    supportsWorktrees: true,
    supportsBookmarks: false,
    supportsAtomicSnapshot: false,
    supportsPushDefaultRemote: true,
    ignoreClassifier: "native" as const,
  };

  const isInsideWorkTree: VcsDriver.VcsDriver["Service"]["isInsideWorkTree"] = (cwd) =>
    gitCommand(
      vcsProcess,
      "GitVcsDriver.isInsideWorkTree",
      cwd,
      ["rev-parse", "--is-inside-work-tree"],
      {
        allowNonZeroExit: true,
        timeoutMs: 5_000,
        maxOutputBytes: 4_096,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0 && result.stdout.trim() === "true"));

  const execute: VcsDriver.VcsDriver["Service"]["execute"] = (input) =>
    gitCommand(vcsProcess, input.operation, input.cwd, input.args, {
      ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.allowNonZeroExit !== undefined ? { allowNonZeroExit: input.allowNonZeroExit } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
      ...(input.appendTruncationMarker !== undefined
        ? { appendTruncationMarker: input.appendTruncationMarker }
        : {}),
    });

  const detectRepository: VcsDriver.VcsDriver["Service"]["detectRepository"] = Effect.fn(
    "detectRepository",
  )(function* (cwd) {
    if (!(yield* isInsideWorkTree(cwd))) {
      return null;
    }

    const root = yield* gitCommand(vcsProcess, "GitVcsDriver.detectRepository.root", cwd, [
      "rev-parse",
      "--show-toplevel",
    ]);
    const gitCommonDir = yield* gitCommand(
      vcsProcess,
      "GitVcsDriver.detectRepository.commonDir",
      cwd,
      ["rev-parse", "--git-common-dir"],
    ).pipe(Effect.orElseSucceed(() => null));

    return {
      kind: "git" as const,
      rootPath: root.stdout.trim(),
      metadataPath: gitCommonDir?.stdout.trim() || null,
      freshness: yield* nowFreshness(),
    };
  });

  const listWorkspaceFiles: VcsDriver.VcsDriver["Service"]["listWorkspaceFiles"] = (cwd) =>
    gitCommand(
      vcsProcess,
      "GitVcsDriver.listWorkspaceFiles",
      cwd,
      [
        ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
      ],
      {
        allowNonZeroExit: true,
        timeoutMs: 20_000,
        maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
        appendTruncationMarker: true,
      },
    ).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0
          ? Effect.gen(function* () {
              const freshness = yield* nowFreshness();
              return {
                paths: splitNullSeparatedPaths(result.stdout, result.stdoutTruncated),
                truncated: result.stdoutTruncated,
                freshness,
              };
            })
          : Effect.fail(
              new VcsProcessExitError({
                operation: "GitVcsDriver.listWorkspaceFiles",
                command: "git ls-files",
                cwd,
                exitCode: result.exitCode,
                detail: result.stderr.trim() || "git ls-files failed",
              }),
            ),
      ),
    );

  const listRemotes: VcsDriver.VcsDriver["Service"]["listRemotes"] = Effect.fn("listRemotes")(
    function* (cwd) {
      const result = yield* gitCommand(
        vcsProcess,
        "GitVcsDriver.listRemotes",
        cwd,
        ["remote", "-v"],
        {
          allowNonZeroExit: true,
          timeoutMs: 5_000,
          maxOutputBytes: 64 * 1024,
        },
      );

      if (result.exitCode !== 0) {
        return yield* new VcsProcessExitError({
          operation: "GitVcsDriver.listRemotes",
          command: "git remote -v",
          cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "git remote -v failed",
        });
      }

      const parsed = parseGitRemoteVerboseOutput(result.stdout);
      const remotes = Array.from(parsed.entries()).flatMap(([name, remote]) => {
        if (!remote.url) {
          return [];
        }
        return [
          {
            name,
            url: remote.url,
            pushUrl: remote.pushUrl ? Option.some(remote.pushUrl) : Option.none(),
            isPrimary: name === "origin",
          },
        ];
      });

      return {
        remotes,
        freshness: yield* nowFreshness(),
      };
    },
  );

  const filterIgnoredPaths: VcsDriver.VcsDriver["Service"]["filterIgnoredPaths"] = Effect.fn(
    "filterIgnoredPaths",
  )(function* (cwd, relativePaths) {
    if (relativePaths.length === 0) {
      return relativePaths;
    }

    const ignoredPaths = new Set<string>();
    const chunks = chunkPathsForGitCheckIgnore(relativePaths);

    for (const chunk of chunks) {
      const result = yield* gitCommand(
        vcsProcess,
        "GitVcsDriver.filterIgnoredPaths",
        cwd,
        [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "check-ignore", "--no-index", "-z", "--stdin"],
        {
          stdin: `${chunk.join("\0")}\0`,
          allowNonZeroExit: true,
          timeoutMs: 20_000,
          maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
          appendTruncationMarker: true,
        },
      );

      if (result.exitCode !== 0 && result.exitCode !== 1) {
        return yield* new VcsProcessExitError({
          operation: "GitVcsDriver.filterIgnoredPaths",
          command: "git check-ignore",
          cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "git check-ignore failed",
        });
      }

      for (const ignoredPath of splitNullSeparatedPaths(result.stdout, result.stdoutTruncated)) {
        ignoredPaths.add(ignoredPath);
      }
    }

    if (ignoredPaths.size === 0) {
      return relativePaths;
    }

    return relativePaths.filter((relativePath) => !ignoredPaths.has(relativePath));
  });

  const initRepository: VcsDriver.VcsDriver["Service"]["initRepository"] = (input) =>
    gitCommand(vcsProcess, "GitVcsDriver.initRepository", input.cwd, ["init"], {
      timeoutMs: 10_000,
      maxOutputBytes: 64 * 1024,
    }).pipe(Effect.asVoid);

  const resolveHeadCommit = (cwd: string) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveHeadCommit",
      cwd,
      args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) {
          return null;
        }
        const commit = result.stdout.trim();
        return commit.length > 0 ? commit : null;
      }),
    );

  const hasHeadCommit = (cwd: string) =>
    execute({
      operation: "GitVcsDriver.checkpoints.hasHeadCommit",
      cwd,
      args: ["rev-parse", "--verify", "HEAD"],
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => result.exitCode === 0));

  const resolveCheckpointCommit = (cwd: string, checkpointRef: string) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveCheckpointCommit",
      cwd,
      args: ["rev-parse", "--verify", "--quiet", `${checkpointRef}^{commit}`],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) {
          return null;
        }
        const commit = result.stdout.trim();
        return commit.length > 0 ? commit : null;
      }),
    );

  const resolveGitCommonDir = (cwd: string) =>
    Effect.gen(function* () {
      const result = yield* execute({
        operation: "GitVcsDriver.checkpoints.resolveGitCommonDir",
        cwd,
        args: ["rev-parse", "--git-common-dir"],
      });
      const gitCommonDir = result.stdout.trim();
      return path.isAbsolute(gitCommonDir) ? gitCommonDir : path.resolve(cwd, gitCommonDir);
    });

  // Gitlinks store the child HEAD, never its uncommitted edits. Enumerate the
  // populated modules in the index even if .gitmodules was deleted this turn.
  const checkpointSubmodules = Effect.fn("GitVcsDriver.checkpointSubmodules")(
    function* (cwd: string, required = false) {
      const operation = "GitVcsDriver.checkpoints.listSubmodules";
      const modes = yield* execute({
        operation,
        cwd,
        args: ["ls-files", "--format=%(objectmode)", "-z", "--", "."],
        allowNonZeroExit: true,
      });
      if (modes.exitCode === 0 && !modes.stdoutTruncated && !modes.stdout.includes("160000\0"))
        return [];

      // displaypath is relative to the workspace, sm_path to the repository root.
      // Keep the latter for the same paths Git renders in the parent patch.
      const result = yield* execute({
        operation,
        cwd,
        args: ["submodule", "foreach", "--quiet", 'printf "%s\\0%s\\0" "$displaypath" "$sm_path"'],
      });
      if (required && result.stdoutTruncated)
        return yield* new VcsProcessExitError({
          operation,
          command: "git submodule foreach",
          cwd,
          exitCode: 1,
          detail: "Incomplete submodule listing.",
        });
      const fields = splitNullSeparatedPaths(result.stdout, result.stdoutTruncated);
      const root = yield* fileSystem.realPath(cwd);
      const modules: Array<{ cwd: string; repositoryPath: string }> = [];
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const relative = fields[i]!;
        if (relative.split("/").includes("..") || path.isAbsolute(relative)) continue;
        const child = path.resolve(root, relative);
        const resolved = yield* fileSystem.realPath(child).pipe(Effect.orElseSucceed(() => null));
        if (resolved === child && child !== root)
          modules.push({ cwd: child, repositoryPath: fields[i + 1]! });
      }
      return modules;
    },
    (effect, cwd, required) =>
      effect.pipe(
        Effect.catch((cause) =>
          required
            ? Effect.fail(
                new VcsProcessExitError({
                  operation: "GitVcsDriver.checkpoints.listSubmodules",
                  command: "git submodule foreach",
                  cwd,
                  exitCode: 1,
                  detail: cause.message,
                }),
              )
            : Effect.logWarning("Could not list submodule checkpoints", { cwd, cause }).pipe(
                Effect.as([]),
              ),
        ),
      ),
  );

  const diffCheckpointTree = Effect.fn("GitVcsDriver.diffCheckpointTree")(function* (
    input: VcsDriver.VcsDiffCheckpointsInput,
    prefix: string,
    remaining: number,
  ): Effect.fn.Return<string, VcsError> {
    const operation = "GitVcsDriver.checkpoints.diffCheckpoints";
    yield* Effect.annotateCurrentSpan({
      "checkpoint.cwd": input.cwd,
      "checkpoint.from_ref": input.fromCheckpointRef,
      "checkpoint.to_ref": input.toCheckpointRef,
      "checkpoint.ignore_whitespace": input.ignoreWhitespace,
      "checkpoint.fallback_from_to_head": input.fallbackFromToHead,
    });

    let fromRevision: string = input.fromCheckpointRef;
    if (input.fallbackFromToHead === true) {
      const resolvedFromCommit = yield* resolveCheckpointCommit(input.cwd, input.fromCheckpointRef);
      if (resolvedFromCommit) {
        fromRevision = resolvedFromCommit;
      } else {
        const headCommit = yield* resolveHeadCommit(input.cwd);
        if (!headCommit) {
          return yield* new VcsProcessExitError({
            operation,
            command: "git diff",
            cwd: input.cwd,
            exitCode: 1,
            detail: "Checkpoint ref is unavailable for diff operation.",
          });
        }
        fromRevision = headCommit;
      }
    }

    const result = yield* execute({
      operation,
      cwd: input.cwd,
      args: [
        "-c",
        "diff.relative=false",
        "-c",
        "diff.suppressBlankEmpty=false",
        "diff",
        "--submodule=short",
        `--src-prefix=a/${prefix}`,
        `--dst-prefix=b/${prefix}`,
        "--patch",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
        `${fromRevision}^{commit}`,
        `${input.toCheckpointRef}^{commit}`,
      ],
      allowNonZeroExit: true,
      maxOutputBytes: remaining,
    });

    if (result.exitCode !== 0) {
      return yield* new VcsProcessExitError({
        operation,
        command: "git diff",
        cwd: input.cwd,
        exitCode: result.exitCode,
        detail: result.stderr.trim() || "Checkpoint ref is unavailable for diff operation.",
      });
    }

    if (result.stdoutTruncated) return result.stdout;
    const patches = [result.stdout];
    let available = remaining - Buffer.byteLength(result.stdout);
    for (const { cwd, repositoryPath } of yield* checkpointSubmodules(input.cwd, false)) {
      if (available <= 0) break;
      // A pre-upgrade checkpoint may have no matching child snapshot.
      if (
        !(yield* resolveCheckpointCommit(cwd, input.fromCheckpointRef)) ||
        !(yield* resolveCheckpointCommit(cwd, input.toCheckpointRef))
      )
        continue;
      const patch = yield* diffCheckpointTree(
        { ...input, cwd, fallbackFromToHead: false },
        `${prefix}${repositoryPath}/`,
        available,
      );
      patches.push(patch);
      available -= Buffer.byteLength(patch);
    }
    return patches.join("");
  });

  const withCheckpointIndex = makeCheckpointIndexScratch(fileSystem, path);
  const captureFiles = Effect.fn("GitVcsDriver.captureFiles")(function* (
    input: VcsDriver.VcsCaptureCheckpointInput,
    indexCopy?: string,
  ) {
    const operation = "GitVcsDriver.checkpoints.captureCheckpoint";
    const gitCommonDir = yield* resolveGitCommonDir(input.cwd);
    return yield* withCheckpointIndex(gitCommonDir, (tempIndexPath) =>
      Effect.gen(function* () {
        const commitEnv: NodeJS.ProcessEnv = {
          ...process.env,
          GIT_INDEX_FILE: tempIndexPath,
          GIT_AUTHOR_NAME: "Not Codex",
          GIT_AUTHOR_EMAIL: "notcodex@users.noreply.github.com",
          GIT_COMMITTER_NAME: "Not Codex",
          GIT_COMMITTER_EMAIL: "notcodex@users.noreply.github.com",
        };

        if (indexCopy) {
          yield* fileSystem.copyFile(indexCopy, tempIndexPath).pipe(
            Effect.mapError(
              (cause) =>
                new VcsProcessExitError({
                  operation,
                  cwd: input.cwd,
                  command: "git index copy",
                  exitCode: 1,
                  detail: cause.message,
                }),
            ),
          );
        } else if (yield* hasHeadCommit(input.cwd)) {
          yield* execute({
            operation,
            cwd: input.cwd,
            args: ["read-tree", "HEAD"],
            env: commitEnv,
          });
        }

        yield* execute({
          operation,
          cwd: input.cwd,
          args: ["add", "-A", "--", "."],
          env: commitEnv,
        });

        const writeTreeResult = yield* execute({
          operation,
          cwd: input.cwd,
          args: ["write-tree"],
          env: commitEnv,
        });
        const treeOid = writeTreeResult.stdout.trim();
        if (treeOid.length === 0) {
          return yield* new VcsProcessExitError({
            operation,
            command: "git write-tree",
            cwd: input.cwd,
            exitCode: 0,
            detail: "git write-tree returned an empty tree oid.",
          });
        }

        const message = `notcodex checkpoint ref=${input.checkpointRef}`;
        const commitTreeResult = yield* execute({
          operation,
          cwd: input.cwd,
          args: ["commit-tree", treeOid, "-m", message],
          env: commitEnv,
        });
        const commitOid = commitTreeResult.stdout.trim();
        if (commitOid.length === 0) {
          return yield* new VcsProcessExitError({
            operation,
            command: "git commit-tree",
            cwd: input.cwd,
            exitCode: 0,
            detail: "git commit-tree returned an empty commit oid.",
          });
        }

        yield* execute({
          operation,
          cwd: input.cwd,
          args: ["update-ref", input.checkpointRef, commitOid],
        });
        return commitOid;
      }),
    );
  });

  const resolveRestoreTarget = Effect.fn("GitVcsDriver.resolveRestoreTarget")(function* (
    input: VcsDriver.VcsRestoreCheckpointInput,
  ) {
    let commitOid = yield* resolveCheckpointCommit(input.cwd, input.checkpointRef);

    if (!commitOid && input.fallbackToHead === true) {
      commitOid = yield* resolveHeadCommit(input.cwd);
    }

    return commitOid;
  });

  const restoreFiles = Effect.fn("GitVcsDriver.restoreFiles")(function* (
    cwd: string,
    commitOid: string,
  ) {
    const operation = "GitVcsDriver.checkpoints.restoreCheckpoint";
    yield* execute({
      operation,
      cwd,
      args: [
        "restore",
        "--no-recurse-submodules",
        "--source",
        commitOid,
        "--worktree",
        "--staged",
        "--",
        ".",
      ],
    });
    yield* execute({
      operation,
      cwd,
      args: ["clean", "-fd", "--", "."],
    });

    const headExists = yield* hasHeadCommit(cwd);
    if (headExists) {
      yield* execute({
        operation,
        cwd,
        args: ["reset", "--quiet", "--", "."],
      });
    }
  });

  // A commit can hold file contents, but cannot represent partial staging,
  // intent-to-add, conflicts or index flags. Keep both until the provider agrees.
  const prepareRewind = Effect.fn("GitVcsDriver.prepareRewind")(
    function* (cwd: string, target: string) {
      const operation = "GitVcsDriver.checkpoints.rewindCheckpoint";
      const ref = CheckpointRef.make(
        `${CHECKPOINT_REFS_PREFIX}/pre-rewind/${NodeCrypto.randomUUID()}`,
      );
      const fail = (detail: string) =>
        new VcsProcessExitError({ operation, command: "git restore", cwd, exitCode: 1, detail });
      const located = yield* execute({
        operation,
        cwd,
        args: ["rev-parse", "--git-path", "index"],
      });
      const index = path.resolve(
        yield* fileSystem.realPath(cwd),
        located.stdout.replace(/\n$/, ""),
      );
      const lock = index + ".lock";
      if (yield* fileSystem.exists(lock)) return yield* fail("The Git index is locked.");
      let retain = false;
      const directory = yield* Effect.acquireRelease(
        fileSystem.makeTempDirectory({
          directory: path.dirname(index),
          prefix: "notcodex-pre-rewind-",
        }),
        (dir) =>
          retain
            ? Effect.void
            : fileSystem.remove(dir, { recursive: true }).pipe(Effect.ignore({ log: "Warn" })),
      );
      const copy = path.join(directory, "index");
      const existed = yield* fileSystem.exists(index);
      if (existed) {
        const mtime = (yield* fileSystem.stat(index)).mtime;
        yield* fileSystem.copyFile(index, copy);
        // Avoid hiding racy changes. A split index must survive shared-index expiry.
        if (Option.isSome(mtime)) {
          const at = Math.floor(mtime.value.getTime() / 1000);
          yield* fileSystem.utimes(copy, at, at);
        }
        yield* execute({
          operation,
          cwd,
          args: ["-c", "core.splitIndex=false", "update-index", "--no-split-index"],
          env: { ...process.env, GIT_INDEX_FILE: copy },
        });
      }
      let changed = false;
      yield* Effect.addFinalizer((exit) =>
        Effect.gen(function* () {
          if (changed && Exit.isFailure(exit)) {
            const files = yield* Effect.result(restoreFiles(cwd, original));
            const staging = yield* Effect.result(
              Effect.acquireUseRelease(
                fileSystem.writeFileString(lock, "", { flag: "wx" }),
                () =>
                  existed
                    ? fileSystem.rename(copy, index)
                    : fileSystem.remove(index, { force: true }),
                () => fileSystem.remove(lock, { force: true }).pipe(Effect.ignore),
              ),
            );
            if (Result.isFailure(files) || Result.isFailure(staging)) {
              retain = true;
              return yield* Effect.logError(
                "Rewind recovery incomplete. Retained Git recovery data.",
                { cwd, ref, directory, files, staging },
              );
            }
          }
          yield* execute({ operation, cwd, args: ["update-ref", "-d", ref] }).pipe(
            Effect.ignore({ log: "Warn" }),
          );
        }),
      );
      const original = yield* captureFiles({ cwd, checkpointRef: ref }, existed ? copy : undefined);
      return {
        apply: Effect.suspend(() => {
          changed = true;
          return restoreFiles(cwd, target);
        }),
      };
    },
    (effect, cwd) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new VcsProcessExitError({
              operation: "GitVcsDriver.checkpoints.rewindCheckpoint",
              command: "git index backup",
              cwd,
              exitCode: 1,
              detail: cause.message,
            }),
        ),
      ),
  );

  // Freeze the participating repositories before changing any index. The target
  // itself may remove a gitlink. Older checkpoints can lack child refs.
  const planRewind = Effect.fn("GitVcsDriver.planRewind")(function* (
    input: VcsDriver.VcsRestoreCheckpointInput,
  ): Effect.fn.Return<Array<Effect.Effect<void, VcsError>>, VcsError, Scope.Scope> {
    const target = yield* resolveRestoreTarget(input);
    if (!target) return [];
    const plan = [(yield* prepareRewind(input.cwd, target)).apply];
    for (const { cwd } of yield* checkpointSubmodules(input.cwd, true)) {
      plan.push(...(yield* planRewind({ ...input, cwd, fallbackToHead: false })));
    }
    return plan;
  });

  const checkpoints: VcsDriver.VcsCheckpointOps = {
    captureCheckpoint: Effect.fn("GitVcsDriver.checkpoints.captureCheckpoint")(function* (input) {
      yield* captureFiles(input);
      const repositories: VcsDriver.CapturedRepository[] = [];
      for (const { cwd, repositoryPath } of yield* checkpointSubmodules(input.cwd, false)) {
        const children = yield* checkpoints.captureCheckpoint({ ...input, cwd }).pipe(
          Effect.catch((cause) =>
            Effect.gen(function* () {
              yield* Effect.logWarning("Submodule checkpoint capture failed", { cwd, cause });
              // A reused ordinal must never pick up a previous attempt's ref.
              yield* checkpoints
                .deleteCheckpointRefs({ cwd, checkpointRefs: [input.checkpointRef] })
                .pipe(Effect.ignore);
              return null;
            }),
          ),
        );
        if (children === null) continue;
        repositories.push({ cwd, path: repositoryPath });
        for (const child of children)
          repositories.push({ ...child, path: repositoryPath + "/" + child.path });
      }
      return repositories;
    }),

    hasCheckpointRef: (input) =>
      resolveCheckpointCommit(input.cwd, input.checkpointRef).pipe(
        Effect.map((commit) => commit !== null),
      ),

    rewindCheckpoint: Effect.fn("GitVcsDriver.checkpoints.rewindCheckpoint")(function* (input) {
      const plan = yield* planRewind(input);
      yield* Effect.all(plan, { discard: true, concurrency: 1 });
      return plan.length > 0;
    }),

    restoreCheckpoint: Effect.fn("GitVcsDriver.checkpoints.restoreCheckpoint")(function* (input) {
      const commitOid = yield* resolveRestoreTarget(input);
      if (!commitOid) return false;
      yield* restoreFiles(input.cwd, commitOid);
      // Do not let a missing snapshot reset a child repository to HEAD.
      for (const { cwd } of yield* checkpointSubmodules(input.cwd, false)) {
        yield* checkpoints
          .restoreCheckpoint({ ...input, cwd, fallbackToHead: false })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Submodule checkpoint restore failed", { cwd, cause }),
            ),
          );
      }
      return true;
    }),

    diffCheckpoints: (input) => diffCheckpointTree(input, "", CHECKPOINT_DIFF_MAX_OUTPUT_BYTES),

    deleteCheckpointRefs: Effect.fn("GitVcsDriver.checkpoints.deleteCheckpointRefs")(
      function* (input) {
        yield* Effect.forEach(
          input.checkpointRefs,
          (checkpointRef) =>
            execute({
              operation: "GitVcsDriver.checkpoints.deleteCheckpointRefs",
              cwd: input.cwd,
              args: ["update-ref", "-d", checkpointRef],
              allowNonZeroExit: true,
            }),
          { discard: true },
        );
        for (const { cwd } of yield* checkpointSubmodules(input.cwd, false)) {
          yield* checkpoints
            .deleteCheckpointRefs({ ...input, cwd })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Submodule checkpoint cleanup failed", { cwd, cause }),
              ),
            );
        }
      },
    ),
  };

  return {
    capabilities,
    execute,
    checkpoints,
    detectRepository,
    isInsideWorkTree,
    listWorkspaceFiles,
    listRemotes,
    filterIgnoredPaths,
    initRepository,
  };
});

export const makeVcsDriver = Effect.gen(function* () {
  const driver = yield* makeVcsDriverShape();
  return VcsDriver.VcsDriver.of(driver);
});

export const make = Effect.gen(function* () {
  const git = yield* makeGitVcsDriverCore();
  return GitVcsDriver.of(git);
});

export const vcsLayer = Layer.effect(VcsDriver.VcsDriver, makeVcsDriver);
export const layer = Layer.effect(GitVcsDriver, make);
