#!/usr/bin/env bash
# rust-core.sh rust [wasm]
# rust-core.sh start [addon] [wasm]
# rust-core.sh ready [addon] [wasm]
#
# Compiles the Rust core in a job of test.yml, beside the other steps of that job (.github/actions/rust-core starts it).
#
# `rust` installs the Rust of clock-generator-core/rust-toolchain.toml, for `wasm` with its WebAssembly target. Two calls at
# once are safe: one waits for the other.
#
# SIMULATOR_BUILD is the way to compile, `shipping` or `quick` (core-cache-key.sh says what they are). Without it: `shipping`.
#
# `start` begins to compile what it is given, the add-on and the module side by side, and returns at once. Without a
# name it does nothing: the job found all it needs in the cache. ADDON_KEY and WASM_KEY are the cache keys the job looked
# up, empty where it has none.
#
# `ready` waits until the compile ended, prints its log and checks each build against its key (core-cache-key.sh, which writes
# `same` to GITHUB_OUTPUT: whether the build may be saved). It fails when a compile failed or was killed, and when a build it
# is given is not there, compiled or from the cache. So a job that calls it before its tests cannot pass without the core.
# It cannot wait for a compile that is gone: the compile holds a lock, which the system frees when its processes end. A
# compile that never ends is stopped by the job's `timeout-minutes`.
#
# The files of a run are in RUNNER_TEMP. Needs RUST_VERSION, rustup, node, npm and flock.
set -euo pipefail

usage() { sed -n '2,4s/^# /usage: /p' "$0" >&2; exit 2; }
SCRIPTS=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
ROOT=$(cd "$SCRIPTS/../.." && pwd -P)
STATE=${RUNNER_TEMP:?}/rust-core
SIMULATOR_BUILD=${SIMULATOR_BUILD:-shipping}
[ $# -ge 1 ] || usage
MODE=$1
shift
for kind in "$@"; do
  case $kind in addon | wasm) ;; *) usage ;; esac
done

file_of() {
  case $1 in
    addon) echo "$ROOT/clock-generator-core/target/engine-node.node" ;;
    wasm) echo "$ROOT/clock-generator-ui/src/worker/core/engine_wasm_session.wasm" ;;
  esac
}

rust() {
  local target=()
  case " $* " in *" wasm "*) target=(--target wasm32-unknown-unknown) ;; esac
  # rustup is on the runner image, so no action installs it. The override keeps rustup from reading rust-toolchain.toml, which
  # would install the WebAssembly target in a job that does not need it
  exec 8> "$STATE/rustup.lock"
  flock 8
  # a second call changes nothing: cargo may be reading rustup's settings by then
  if [ -e "$STATE/rust${target:+-wasm}.installed" ]; then exec 8>&-; return; fi
  rustup toolchain install "${RUST_VERSION:?}" --profile minimal ${target[@]+"${target[@]}"} --no-self-update
  rustup default "$RUST_VERSION"
  rustup override set "$RUST_VERSION" --path "$ROOT/clock-generator-core"
  touch "$STATE/rust.installed" "$STATE/rust${target:+-wasm}.installed"
  exec 8>&-
}

build() {
  local settings
  # for this compile alone: the tests of the core in the same job keep the profiles of Cargo.toml
  settings=$("$SCRIPTS/core-cache-key.sh" settings "$1" "$SIMULATOR_BUILD") || return 1
  # shellcheck disable=SC2086 # one word for each variable
  [ -z "$settings" ] || export $settings
  case $1 in
    addon) cd "$ROOT/clock-generator" && npm run build:core-addon ;;
    wasm) cd "$ROOT/clock-generator-ui" && npm run build:core ;;
  esac
}

compile() {
  local kind
  rust "$@"
  echo "Rust is installed after $SECONDS s"
  for kind in "$@"; do
    { if build "$kind" > "$STATE/$kind.log" 2>&1; then echo "$SECONDS" > "$STATE/$kind.done"; fi; } &
  done
  wait
}

start() {
  local kind built
  [ $# -gt 0 ] || { echo "Nothing to compile."; return; }
  for kind in "$@"; do
    # a file of an older cache must never pass for the build of this job
    built=$(file_of "$kind")
    rm -f "${built:?}" "${STATE:?}/${kind:?}.done"
    case $kind in
      addon) echo "${ADDON_KEY:-}" > "$STATE/$kind.key" ;;
      wasm) echo "${WASM_KEY:-}" > "$STATE/$kind.key" ;;
    esac
  done
  # taken here and inherited by the compile, so that `ready` finds it taken however soon it comes
  exec 9> "$STATE/compiling"
  flock 9
  nohup "$SCRIPTS/rust-core.sh" compile "$@" > "$STATE/compile.log" 2>&1 < /dev/null &
  echo "Compiling the $SIMULATOR_BUILD way beside the next steps: $*"
}

ready() {
  local kind built failed=0 before=$SECONDS
  if [ -e "$STATE/compiling" ]; then
    flock "$STATE/compiling" true
    echo "Waited $((SECONDS - before)) s for the compile."
    cat "$STATE/compile.log"
  fi
  for kind in "$@"; do
    if [ -e "$STATE/$kind.key" ]; then
      if [ -e "$STATE/$kind.log" ]; then cat "$STATE/$kind.log"; fi
      if [ ! -e "$STATE/$kind.done" ]; then
        echo "::error::The Rust core ($kind) did not compile. The log is above."
        failed=1
        continue
      fi
      echo "Compiled ($kind) $(cat "$STATE/$kind.done") s after the start."
      "$SCRIPTS/core-cache-key.sh" check "$kind" "$SIMULATOR_BUILD" "$(cat "$STATE/$kind.key")" || failed=1
    fi
    built=$(file_of "$kind")
    if [ ! -s "$built" ]; then
      echo "::error::There is no Rust core ($kind) to test with: $built is missing."
      failed=1
    fi
  done
  return "$failed"
}

mkdir -p "$STATE"
case $MODE in
  rust | start | compile) "$MODE" "$@" ;;
  ready) [ $# -gt 0 ] || usage; ready "$@" ;;
  *) usage ;;
esac
