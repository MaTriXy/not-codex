#!/usr/bin/env bash
# Looks for secrets in every commit that is ours. The imported upstream commits hold hundreds of made-up
# keys in test data, so the scan leaves them out. Needs Docker or Podman. Nothing is sent anywhere.
set -euo pipefail

# gitleaks v8.30.1
image=ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f

repo="$(git -C "$(dirname -- "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
git_dir="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)"
tool="${NOT_CODEX_CONTAINER_TOOL:-docker}"

if [[ "$(git -C "$repo" rev-parse --is-shallow-repository)" == true ]]; then
  echo "scan-secrets.sh: this checkout has no full history." >&2
  exit 1
fi
head="$(git -C "$repo" rev-parse HEAD)"
# The newest import. Every older import is part of its history.
import="$(git -C "$repo" log -1 --format=%H --grep='^Upstream-Pin: ')"
[[ -n "$import" ]] || { echo "scan-secrets.sh: no upstream import in this history." >&2 && exit 1; }

exec "$tool" run --rm --network none --user "$(id -u):$(id -g)" \
  --volume "$git_dir:/repo.git:ro" \
  --volume "$repo/.gitleaksignore:/ignore:ro" \
  "$image" git --no-banner --redact --verbose \
  --gitleaks-ignore-path /ignore --log-opts "$head ^$import" /repo.git
