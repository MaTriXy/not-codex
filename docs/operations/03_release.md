# Release runbook

Not Codex has published no release yet. The two release workflows are in the repository, but GitHub Actions is off, so nothing runs. Both start only by hand, never on a push or a schedule.

| Workflow                                      | Result                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| `.github/workflows/release.yml`               | Desktop packages, server archives, a GitHub release and, when switched on, npm |
| `.github/workflows/mobile-eas-production.yml` | A mobile store build, or an over-the-air update to installed apps              |

There is one channel, stable. The app also has a nightly channel in its code and its settings. We build nothing for it.

## Before the first release

- [ ] Reserve the npm name `notcodex`. Imported code asks npm for `notcodex@<version>`, so whoever owns that name can run code on the machines of our users. See [Hosted services](../upstream/hosted-services.md).
- [ ] Decide the version. The apps keep the version of the upstream pin, because model rules compare it ([why](../upstream/README.md#decisions)). A second release from the same pin needs a higher version.
- [ ] Set the credentials below. Unsigned macOS and Windows packages show a warning when people open them, and macOS cannot update an unsigned app.
- [ ] Give the GitHub environment `production` a required reviewer.
- [ ] Turn GitHub Actions on and let CI pass on `main`.
- [ ] Update [Install](../user/install.md), the README and the website. They say that no package exists. The messages of the app link to that page too: change `packages/shared/src/installGuide.ts` and the files that import it.

## Make a release

1. Wait until CI has passed on the commit at the top of `main`. The workflow checks this.
2. Start **Release** on `main` with **publish** off. Leave the version empty to use the one in `apps/server/package.json`.
3. Download the files from the draft release. Install and open them on each system. Look at the pictures in the `first-screen-linux` artifact.
4. Start **Release** again with **publish** on. It builds the same commit again, replaces the draft and makes it public. Then it publishes the npm package if the repository variable `PUBLISH_NPM` is `true`, and commits the version to `main` if it changed.
5. Check the public files: the installer (`scripts/install.sh`), `npx notcodex@<version>`, and **Update server** from a client to a server of the previous version.

A version with a suffix, such as `0.1.18-rc.1`, becomes a prerelease. It is not marked as latest, and npm gets it under `next`.

A public release never changes, because installers and the updater compare its files with `SHA256SUMS`. To correct one, release a higher version. After a failed run, start again: it replaces the draft.

## What the workflow keeps in order

- **Archives before npm.** The npm package holds only a small launcher that downloads the server archive of the same version from the GitHub release. The release becomes public first.
- **Linux before Windows.** The Windows app carries the Linux server archive for its WSL backend.
- **One manifest for both Macs.** `scripts/merge-release-update-manifests.ts` joins the update manifests of the two architectures.
- **The update feed is this repository.** The Linux job sets `NOT_CODEX_DESKTOP_UPDATE_REPOSITORY`. The other jobs take it from `GITHUB_REPOSITORY`. A package that you build yourself has no feed.

Packages: macOS arm64 and x64 (DMG), Windows x64 (installer), Linux x64 (AppImage and `.deb`). Server archives: Linux x64, macOS arm64, Windows x64. Node cannot make a single executable for macOS x64. There are no arm64 builds for Linux and Windows.

The hosted web app and the Connect relay are not part of a release. We run neither.

## Linux packages

The packages must open on Ubuntu 24.04, so they must not need a glibc newer than 2.39. `scripts/linux-after-pack.ts` stops a build that does. Therefore the build runs in an Ubuntu 24.04 container, on your machine and in the workflow alike:

```sh
scripts/linux-packages/build.sh --cache-dir ~/.cache/not-codex-linux
```

You need an x64 machine with Docker or Podman, no Node, and about 15 GB of free disk space. The script builds the last commit, not your open changes, and writes to `release/`. It then installs the `.deb` in a second, plain container, opens both packages with an empty home on a hidden display, and stops if the first screen does not appear. The pictures are in `release/check/`. Run it with `--help` for the options.

The base image, Node, pnpm, Rust and all packages in the lockfile are pinned. Ubuntu packages are not, so two builds of one commit are equal in content but not in every byte.

The images stay for the next build. Remove them with `docker image rm`, names `not-codex-linux-build` and `not-codex-linux-check`.

## Windows payload topology and update validation

The server is in `resources/server.asar`. Native modules and large web assets are in `server.asar.unpacked`, so an update downloads only what changed. The Linux server archive is `resources/wsl-runtime.tar.gz` with its SHA-256 beside it, passed with `--wsl-runtime`. Do not let the packager unpack whole packages: thousands of small files make the update download large. `scripts/build-desktop-artifact.ts` checks all of this.

## Rules for the source

- `engines.node` in the root `package.json` is an exact version. The build of the server archive needs that Node.
- `scripts/fixtures/desktop-launch` holds an old database on purpose. It tests that a new package can open it. Never make it again.
- `apps/server/src/policy/fixtures/v*.json` are frozen copies of released managed policies. At each stable release, copy `current.json` to `v<version>.json`, and freeze new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.
- `vp run release:smoke` tests the version and manifest scripts without a release.

## Data of the earlier app

The app before the new base also used `~/.notcodex`. When the folder holds `state.sqlite` but no `statev2.sqlite` (`packages/shared/src/earlierData.ts`), the server and the commands stop with a message, and the desktop app shows a window and quits. They change nothing in the folder. Users see [what to do](../user/updating.md#data-of-the-earlier-not-codex-app). Mention this in the notes of the first release.

## Credentials

Set these in the GitHub repository. A signing group must be complete or empty. An empty group gives an unsigned package and a warning. A partly filled one stops the build.

### Release App

- Secret `RELEASE_APP_ID`: the client ID of the GitHub App. The numeric App ID also works.
- Secret `RELEASE_APP_PRIVATE_KEY`

The app commits the new version to `main`. It needs write access to contents and must be allowed to push to `main`. The release itself uses the token of the workflow.

### npm trusted publishing

In the settings of the npm package, add GitHub Actions as the trusted publisher: this repository, workflow `release.yml`, environment `production`. No npm token is needed. Then set the repository variable `PUBLISH_NPM` to `true`.

### Apple signing and notarization (macOS)

- Secrets: `CSC_LINK` (the `.p12` in base64), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (text of the `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64)
- Variable: `APPLE_TEAM_ID`

1. Create the App ID `com.notcodex.notcodex` with Associated Domains.
2. Create a Developer ID Application certificate and a provisioning profile for that App ID.
3. Export the certificate with its key as `.p12`.
4. Create a team API key in App Store Connect.

The packager gives the app only the passkey entitlements that the profile contains. After Apple approves a capability, create the profile again. For passkeys, see [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`. The Entra app needs the signer role for the certificate profile.

### Expo and the stores (mobile)

- Secrets: `EXPO_TOKEN`, and the Release App above for a new version number
- Variables: `NOT_CODEX_EAS_PROJECT_ID`, `NOT_CODEX_EAS_OWNER`, `APPLE_TEAM_ID`
- `ascAppId` in `apps/mobile/eas.json`, and the store credentials in the Expo project

## Mobile releases

Start **Mobile EAS Production** on a branch.

- **build** makes a production build, submits iOS to TestFlight and Android to the internal track. With a version, it first commits that version to `apps/mobile/app.config.ts`. After Apple approves a version, the next iOS build needs a higher one. Release to the stores by hand.
- **update** sends the JavaScript of the current commit to installed apps. It reaches only apps with the same native fingerprint. After a native change, make a build.

Start both from the workflow, not from a laptop. The fingerprint depends on the operating system.

## When a run fails

- **CI has not passed.** The commit has no successful CI run on `main`.
- **Some signing secrets are missing.** Complete the group or remove all of it.
- **The Linux job cannot find the first screen.** The log shows the text of the window and the output of the app. The picture is in `first-screen-linux`.
- **npm publish fails.** Check the trusted publisher: workflow name and environment must match. The GitHub release is already public, so run only the failed job again.
