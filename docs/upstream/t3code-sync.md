# T3 Code upstream sync

Not Codex is a derivative of T3 Code, but its Git history starts with an independent import commit.
Upstream changes are therefore reviewed and ported semantically instead of being merged wholesale.

The machine-readable sync state is stored in [`t3code-sync.json`](./t3code-sync.json). Its
`lastAudited` commit advances only after every commit in an upstream window has a recorded
disposition: ported, already present, replaced, deferred, or rejected. `lastIntegrated` advances
only after all accepted ports for that window are merged.

## Weekly report

The [upstream review workflow](../../.github/workflows/t3-upstream.yml) runs on Mondays at
06:17 UTC and can also be started manually from GitHub Actions. The job summary shows the
public head, both ledger checkpoints, the count of unclassified commits after the audit
and the total number of deferred decisions. It excludes commits already classified ahead
of the audit checkpoint. The workflow reads commit history only and leaves the ledger
and application unchanged. Use the local audit for path overlap and merge conflicts.

## Local audit

Sync the ignored full-history reference clone and generate a report:

```bash
vp run upstream:t3:sync
vp run upstream:t3:audit
```

For a smaller review, select the last commit to include from the upstream history.

```bash
base=$(node -p "require('./docs/upstream/t3code-sync.json').lastAudited.sha")
through=$(git -C .repos/t3code-upstream rev-list --first-parent --reverse "$base..origin/main" | sed -n '25p')
if test -n "$through"; then
  vp run upstream:t3:audit --through "$through"
fi
```

The example selects 25 first-parent commits when at least 25 remain. Otherwise run the full audit.
The report also includes any side branches merged in the selected range. The endpoint must be a
full commit SHA between the last audit and the configured upstream branch. The merge simulation
uses the same endpoint. Git inspects batches of 128 commits concurrently and retains revision order
and both sides of copies and renames.

Use `node scripts/audit-t3code-upstream.ts --json` to pipe the report to a JSON parser.
Running the script directly keeps the task runner’s command banner out of stdout. The audit
leaves the state file, commits and Git remotes unchanged. It audits the configured
`source.branch` remote-tracking ref directly, independent of the reference clone's checked-out
branch or detached `HEAD`. Its private local audit ref is replaceable after a valid upstream history
rewrite. Both report formats emit full, ledger-compatible commit SHAs.

## Porting rules

1. Classify every upstream commit before advancing `lastAudited`.
2. Port contracts and shared runtime changes before their server and client consumers.
3. Bring over or adapt upstream tests before porting implementation behavior.
4. Use isolated worktree branches and include the upstream commit SHA in each pull request.
5. Never automatically import T3 branding, marketing copy, hosted-service configuration, release
   identity, or legal text.
6. Preserve Not Codex Automations, Loopy and LoopAny integrations, multi-provider behavior, and
   Not Codex package/native-module names.
7. Run targeted tests, `vp check`, and `vp run typecheck` for every port. Native mobile ports also
   require `vp run lint:mobile`.

The audit report highlights path overlap after translating configured upstream-to-local renames,
alongside the raw Git merge simulation and changes under protected paths. Detected Git renames and
copies contribute both their source and destination paths. Upstream risk paths are the union of
paths touched by every commit in the audit window, so a later revert cannot erase an earlier
branding or legal review signal. The audit also rejects an advanced `lastAudited` boundary when any
earlier upstream commit lacks a disposition. These signals identify review risk; they do not make
automatic disposition decisions.
