#!/usr/bin/env bash
# Builds the AppImage, the .deb and the server archive in an Ubuntu 24.04 container, then opens both
# desktop packages on a hidden display.
# Only the committed state of the repository enters the build. Needs Docker or Podman.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: scripts/linux-packages/build.sh [options]

  --ref <commit>       Commit to build. Default: HEAD
  --version <version>  Version of the packages. Default: the version in apps/server/package.json
  --output-dir <dir>   Where the packages go. Default: release
  --cache-dir <dir>    Keeps downloads between builds. Default: nothing is kept
  --skip-check         Do not install and open the packages

Environment:
  NOT_CODEX_CONTAINER_TOOL             docker or podman
  NOT_CODEX_BUILD_CPUS                 CPU limit. Default: 6, or all when there are fewer
  NOT_CODEX_BUILD_MEMORY               Memory limit. Default: 14g
  NOT_CODEX_DESKTOP_UPDATE_REPOSITORY  owner/repository of the update feed. Default: no feed
USAGE
}

die() {
  printf 'build.sh: %s\n' "$1" >&2
  exit 1
}

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
repo="$(git -C "$here" rev-parse --show-toplevel)"
ref=HEAD
version=""
output_dir="$repo/release"
cache_dir=""
check=true

while (($# > 0)); do
  case "$1" in
    --ref | --version | --output-dir | --cache-dir) (($# > 1)) || die "$1 needs a value." ;;&
    --ref) ref="$2" && shift 2 ;;
    --version) version="$2" && shift 2 ;;
    --output-dir) output_dir="$2" && shift 2 ;;
    --cache-dir) cache_dir="$2" && shift 2 ;;
    --skip-check) check=false && shift ;;
    -h | --help) usage && exit 0 ;;
    *) usage >&2 && die "Unknown option: $1" ;;
  esac
done

[[ "$(uname -m)" == x86_64 ]] || die "This recipe builds x64 packages and needs an x64 machine."

tool="${NOT_CODEX_CONTAINER_TOOL:-}"
if [[ -z "$tool" ]]; then
  for candidate in docker podman; do
    if "$candidate" info >/dev/null 2>&1; then tool="$candidate" && break; fi
  done
fi
[[ -n "$tool" ]] || die "Neither Docker nor Podman works for this user."

commit="$(git -C "$repo" rev-parse --verify "$ref^{commit}")"
git_dir="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)"
read_json() { git -C "$repo" show "$commit:$1" | sed -n "s/^ *\"$2\": \"\\([^\"]*\\)\".*/\\1/p" | head -n 1; }
node_version="$(read_json package.json node)"
pnpm_version="$(read_json package.json packageManager)"
pnpm_version="${pnpm_version#pnpm@}"
[[ -n "$version" ]] || version="$(read_json apps/server/package.json version)"
[[ -n "$node_version" && -n "$pnpm_version" && -n "$version" ]] || die "Could not read the versions of $commit."

mkdir -p -- "$output_dir"
output_dir="$(cd -- "$output_dir" && pwd -P)"

if [[ -n "$(git -C "$repo" status --porcelain)" ]]; then
  echo "build.sh: the working tree has changes. They are not part of this build." >&2
fi
echo "Building $version from ${commit:0:12} with $tool."

image() {
  "$tool" build --target "$1" --tag "not-codex-linux-$1:$node_version" \
    --build-arg "NODE_VERSION=$node_version" --build-arg "PNPM_VERSION=$pnpm_version" "$here"
}

cpus="$(nproc)"
if ((cpus > 6)); then cpus=6; fi
run=("$tool" run --rm --init
  --cpus "${NOT_CODEX_BUILD_CPUS:-$cpus}" --memory "${NOT_CODEX_BUILD_MEMORY:-14g}"
  --env "VERSION=$version")
# Rootless Podman maps the caller to root, unless told to keep the id.
as_user=(--user "$(id -u):$(id -g)")
if [[ "$(basename -- "$tool")" == podman ]]; then as_user+=(--userns=keep-id --security-opt label=disable); fi

image build
build_args=("${as_user[@]}"
  --env "COMMIT=$commit"
  --env "NOT_CODEX_DESKTOP_UPDATE_REPOSITORY=${NOT_CODEX_DESKTOP_UPDATE_REPOSITORY:-}"
  --volume "$git_dir:/source.git:ro"
  --volume "$here/build-in-container.sh:/build.sh:ro"
  --volume "$output_dir:/output")
if [[ -n "$cache_dir" ]]; then
  mkdir -p -- "$cache_dir"
  cache_dir="$(cd -- "$cache_dir" && pwd -P)"
  build_args+=(--volume "$cache_dir:/home/build/.cache")
fi
"${run[@]}" "${build_args[@]}" "not-codex-linux-build:$node_version" bash /build.sh

if [[ "$check" == true ]]; then
  image check
  # Root installs the .deb, and Chromium needs more shared memory than a container has by default.
  "${run[@]}" --shm-size 1g \
    --env "OWNER=$(id -u):$(id -g)" \
    --volume "$here/check-in-container.sh:/check.sh:ro" \
    --volume "$here/first-screen.ts:/first-screen.ts:ro" \
    --volume "$output_dir:/output" \
    "not-codex-linux-check:$node_version" bash /check.sh
fi

echo "The packages are in $output_dir"
