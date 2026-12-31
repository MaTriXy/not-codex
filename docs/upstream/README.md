# Follow T3 Code

Not Codex is built on [T3 Code](https://github.com/pingdotgg/t3code), which is MIT licensed. We do not follow it commit by commit. From time to time we import one whole commit, the pin. [`pin.json`](./pin.json) names it.

- **`vendor/t3code`** holds one commit for each import. Its content is only what the script writes: T3 Code at the pin, with our names. `Upstream-Pin:` in the commit message names the T3 commit.
- **`main`** merges that branch and holds our layer: identity, defaults and features.

## Rules

1. Nobody edits `vendor/t3code` by hand. The same pin and script always give the same tree.
2. Our code lives in our own files.
3. An imported file that we change is a hook. [`hooks.json`](../../scripts/upstream/hooks.json) lists every one with its reason. Keep the list short: each entry can conflict at the next import.
4. A rule for many files belongs in [`config.ts`](../../scripts/upstream/config.ts). It holds the names, the dropped files, the names that must stay (`KEPT_NAMES`), what must never appear (`DENIED`) and what our own app code must not offer (`DENIED_IN_APP`).
5. Always join an import with a merge commit. A squash or a rebase loses the common ancestor, and the next import then conflicts everywhere.

`vp run upstream:check` enforces rules 3 and 4, and that the pin is part of the history. It needs the full history, not a shallow clone.

## Import a newer pin

You need Git, the Node version of the new pin and about 6 GB of free space in the temporary folder (`TMPDIR`, else `/var/tmp`).

```sh
vp run upstream:import latest          # or a full T3 Code commit; writes vendor/t3code
git switch -c import/t3code main
git merge vendor/t3code
vp i
vp run upstream:check && vp run check && vp run test
```

The import touches neither your files nor your branch. It uses the script version in your checkout. Add `--dry-run` to see the result without a commit.

- **It stops with "expected n matches".** T3 changed a place that `IDENTITY_EDITS` edits. Look at the new code and correct the entry.
- **It lists leftovers.** T3 added a name, key or host. Add a rule, a kept name with a reason, or a dropped path.
- **`pnpm-lock.yaml` conflicts.** Take the vendor side with `git checkout --theirs pnpm-lock.yaml`, then run `vp i` and add the file.
- **Another file conflicts.** It is in `hooks.json`. Read the reason there, keep the upstream side and apply our few lines again.
- **A file that we changed is deleted upstream.** Find where the behavior moved. Move the hook, or remove it.

Then start the app with a scratch home, look at it in light and dark, and run one short turn. Read T3's release notes for new hosted services, new telemetry and new database migrations. Write what you learn under [Notes](#notes).

After a change to `config.ts`, import the same pin again and merge. That gives a second commit for the same pin.

## Decisions

- [Hosted services](./hosted-services.md): what is off, and how to run your own.
- [Model manifest](./model-manifest.md): which file each app version reads.
- [MCP names](./mcp-names.md): which names we changed, and which stay.
- **Version number.** The apps keep T3 Code's version. Model rules and connected servers compare the app version with T3 Code versions, so a lower number of our own would switch models and features off.
- **Issue triage.** T3's triage command and button send users to T3's process. The command is removed and the server reports `triage: false`.
- **Workflows.** T3's release, deploy and bot workflows are not imported. Ours are in `.github/workflows`.
- **`ARTWORK_FILE`.** [`artwork.json`](./artwork.json) holds the checksums of T3's logos, so that the check finds a copy under any name.

## Notes

| Pin          | T3 date    | Notes                                                                                                                                                          |
| ------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `637d006fa9` | 2026-12-31 | First import. Replaces the earlier code base. The ledger of single upstream commits (`docs/upstream/t3code-sync.json`) ends here and stays in the Git history. |
| `637d006fa9` | 2026-12-31 | Imported again with new rules: no dead hosts in the podspecs and the policy example, and no T3 Chat pages.                                                     |
