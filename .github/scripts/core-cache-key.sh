#!/usr/bin/env bash
# core-cache-key.sh key <addon|wasm>
# core-cache-key.sh check <addon|wasm> <key>
#
# The cache key of the compiled Rust core in test.yml: `addon` is the Node add-on (clock-generator-core/target/engine-node.node),
# `wasm` the module of the site (clock-generator-ui/src/worker/core/engine_wasm_session.wasm).
#
# `key` prints the key. A cached build is used in place of a new one, so the key holds everything that goes into the build:
# the runner (system, processor type, image and its version), the version of Rust, the cargo profile, and one hash over the
# files of the commit (their paths and contents), the npm script that builds, and the variables that change what cargo
# does. It is exact: never look it up with a shorter key to fall back to. Raise VERSION when the way of building changes
# in a way that none of these shows.
#
# `check` runs after a build, in the job that built. It fails when Rust is not the version of the key, or when cargo read
# a source file that the key does not hold. It writes `same=true|false` to GITHUB_OUTPUT: whether this job has the key it was
# given. The job that builds also looked the key up, so GitHub cannot have given the two different runner images. It has another
# one when no key was worked out, as in a release, or when a step between the two changed a setting of cargo: the build is good
# for its own job then, but must not be saved under that key.
#
# Reads the commit that is checked out (HEAD), RUST_VERSION, and RUNNER_OS, RUNNER_ARCH, ImageOS and ImageVersion, which
# GitHub sets on its runners. Needs git and jq.
set -euo pipefail

# 2: each job compiles for itself, the add-on and the module side by side (rust-core.sh)
VERSION=2
usage() { sed -n '2,3s/^# /usage: /p' "$0" >&2; exit 2; }
[ $# -ge 2 ] || usage
MODE=$1
KIND=$2
ROOT=$(git rev-parse --show-toplevel)
CORE=clock-generator-core

# .cargo of the repository too: cargo reads the configuration of every folder above the one it runs in
PATHS=(.cargo "$CORE/.cargo" "$CORE/Cargo.toml" "$CORE/Cargo.lock" "$CORE/rust-toolchain.toml" "$CORE/scripts/build.mjs" "$CORE/crates/core")
case $KIND in
  addon)
    PATHS+=("$CORE/crates/job" "$CORE/crates/node")
    PROFILE=addon
    PACKAGE=clock-generator/package.json
    SCRIPT=build:core-addon
    DEPS=$CORE/target/addon/libengine_node.d
    ;;
  wasm)
    PATHS+=("$CORE/crates/wasm-session")
    PROFILE=wasm32-release
    PACKAGE=clock-generator-ui/package.json
    SCRIPT=build:core
    DEPS=$CORE/target/wasm32-unknown-unknown/release/engine_wasm_session.d
    ;;
  *) usage ;;
esac

key() {
  local files script settings hash
  files=$(git -C "$ROOT" ls-tree -r HEAD -- "${PATHS[@]}")
  script=$(git -C "$ROOT" show "HEAD:$PACKAGE" | jq -er --arg name "$SCRIPT" '.scripts[$name]')
  settings=$(env -0 | { grep -zE '^(CARGO|RUST|CLOCK_GENERATOR_CORE_)' || true; } | sort -z | sha256sum)
  hash=$(printf '%s\n' "$files" "$script" "$settings" | sha256sum | cut -d ' ' -f 1)
  echo "rust-core-$KIND-v$VERSION-${RUNNER_OS:?}-${RUNNER_ARCH:?}-${ImageOS:?}-${ImageVersion:?}-rust${RUST_VERSION:?}-$PROFILE-$hash"
}

check() {
  local expected=$1 installed file path uncovered=0 own
  installed=$(cd "$ROOT/$CORE" && rustc --version)
  if [[ $installed != "rustc $RUST_VERSION "* ]]; then
    echo "::error::The Rust core was built with $installed, and the cache key says $RUST_VERSION."
    exit 1
  fi
  # cargo's list of the source files of the build: `<output>: <file> <file> ...`
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    path=${file#"$ROOT"/}
    case $path in
      "$CORE"/target/*) continue ;;
    esac
    for own in "${PATHS[@]}"; do
      if [ "$path" = "$own" ] || [[ $path == "$own"/* ]]; then continue 2; fi
    done
    echo "::error::The Rust core is built from $path, which its cache key does not hold: add it to PATHS in .github/scripts/core-cache-key.sh."
    uncovered=1
  done < <(sed 's/^[^:]*: *//' "$ROOT/$DEPS" | tr ' ' '\n')
  [ -s "$ROOT/$DEPS" ] || { echo "::error::cargo left no list of source files at $DEPS."; exit 1; }
  [ "$uncovered" = 0 ] || exit 1

  local same=false
  if [ "$(key)" = "$expected" ]; then same=true; fi
  echo "The key of this job is that of the run: $same"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "same=$same" >> "$GITHUB_OUTPUT"; fi
}

case $MODE in
  key) [ $# = 2 ] || usage; key ;;
  check) [ $# = 3 ] || usage; check "$3" ;;
  *) usage ;;
esac
