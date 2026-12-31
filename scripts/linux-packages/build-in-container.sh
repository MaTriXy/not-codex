#!/usr/bin/env bash
# Runs inside the build image. build.sh starts it.
set -euo pipefail

export npm_config_store_dir="$HOME/.cache/pnpm-store" CARGO_HOME="$HOME/.cache/cargo"
export CI=1 DO_NOT_TRACK=1 VP_HOME="$HOME/.cache/vite-plus"

git config --global --add safe.directory /source.git
git init --quiet /work/not-codex
cd /work/not-codex
git fetch --quiet --depth=1 file:///source.git "$COMMIT"
git checkout --quiet --detach FETCH_HEAD

pnpm install --frozen-lockfile \
  --filter @notcodex/desktop... --filter notcodex... --filter @notcodex/scripts...
export PATH="$PWD/node_modules/.bin:$PATH"

node scripts/update-release-package-versions.ts "$VERSION"

# One target builds both formats: the script adds the .deb to every AppImage build.
node scripts/build-desktop-artifact.ts --platform linux --target AppImage --arch x64 \
  --build-version "$VERSION" --output-dir /work/packages --verbose

# The server archive holds the same bundle as one executable. The npm package and the WSL backend of
# the Windows app download or embed it.
monitor=/work/resource-monitor/linux-x64
install -D -m 0755 native/resource-monitor/target/x86_64-unknown-linux-gnu/release/notcodex-resource-monitor \
  "$monitor/notcodex-resource-monitor"
node apps/server/scripts/cli.ts build-exe
node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$VERSION" \
  --resource-monitor-dir "${monitor%/*}" --output-dir /work/packages
node scripts/smoke-cli-archive.ts --archive /work/packages/*.tar.gz --expect-version "$VERSION"

cd /work/packages
shopt -s nullglob
packages=(*.AppImage *.deb *.tar.gz)
((${#packages[@]} == 3)) || { ls -la && echo "Expected one AppImage, one .deb and one server archive." >&2 && exit 1; }
# The update manifests exist only in a build that names an update feed.
manifests=(*-linux.yml)
cp -- "${packages[@]}" "${manifests[@]}" /output/
(cd /output && sha256sum -- "${packages[@]}" | tee SHA256SUMS-linux-x64)
