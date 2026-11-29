#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "AppWeaver initialization failed: $*" >&2
  echo "No application started. See ALPINE_DOCKER.md for volume upgrades." >&2
  exit 1
}

seed=/opt/appweaver-seed
requested_sha="${APPWEAVER_GIT_SHA:-}"
if [[ ! "$requested_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
  fail "APPWEAVER_GIT_SHA must be the image seed's full 40-character commit SHA."
fi
requested_sha="${requested_sha,,}"
seed_sha="$(git -C "$seed" rev-parse --verify 'HEAD^{commit}')" \
  || fail "The image has no valid prebuilt seed."
[ "$seed_sha" = "$requested_sha" ] \
  || fail "APPWEAVER_GIT_SHA does not match this image's seed; use a matching image rather than overriding its SHA."

[ -w /workspace ] \
  || fail "Mount a persistent volume writable by UID/GID 1000 at /workspace, not only /workspace/appweaver."

# Refuse an old flat volume layout instead of creating a second installation.
if [ -e /workspace/.git ] \
  && [ -f /workspace/src/index.ts ] && [ -f /workspace/scripts/docker-entrypoint-alpine.sh ]; then
  fail "Legacy installation found at the volume root. Back up the stopped volume and move the installation into an appweaver/ subdirectory before remounting at /workspace. Existing files were left untouched."
fi

mkdir -p /workspace/appweaver \
  || fail "Cannot create /workspace/appweaver in the persistent workspace."
cd /workspace/appweaver \
  || fail "Cannot enter /workspace/appweaver."

if [ ! -f package.json ]; then
  shopt -s dotglob nullglob
  entries=(*)
  shopt -u dotglob nullglob
  [ "${#entries[@]}" -eq 0 ] \
    || fail "Expected an empty installation or existing checkout; existing files were left untouched."

  # Publish only a complete copy. Failed copies remain beside the empty target
  # for inspection; no existing installation or user data is overwritten.
  staging="$(mktemp -d /workspace/.appweaver-seed.XXXXXX)" \
    || fail "Cannot create a seed staging directory."
  cp -a "$seed/." "$staging/" \
    || fail "Seed copy failed; inspect $staging."
  cd /workspace
  rmdir /workspace/appweaver \
    || fail "Installation is no longer empty; inspect $staging."
  mv -T "$staging" /workspace/appweaver \
    || fail "Cannot publish seed; inspect $staging."
  cd /workspace/appweaver
fi

repo_root="$(git rev-parse --show-toplevel)" || fail "Installation is not a Git checkout."
[ "$(cd "$repo_root" && pwd -P)" = "$(pwd -P)" ] \
  || fail "The installation must be the Git repository root."
git symbolic-ref --quiet HEAD >/dev/null \
  || fail "Existing checkout is detached. Configure an update branch/upstream and run bun run runtime:prepare explicitly before starting."
git diff --cached --quiet --no-ext-diff --ignore-submodules=none HEAD -- . \
  || fail "Tracked files have staged changes. Preserve/review edits before starting."
git diff --quiet --no-ext-diff --ignore-submodules=none -- . \
  || fail "Tracked files have unstaged changes. Preserve/review edits before starting."
[ -f scripts/prepare-runtime.ts ] \
  || fail "Installed revision predates runtime preparation. Follow the stopped-volume upgrade instructions before starting."
echo "AppWeaver seed: $seed_sha; installed core: $(git rev-parse HEAD)"

mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
exec bun run start
