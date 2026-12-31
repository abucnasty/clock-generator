#!/usr/bin/env bash
# preview-build.sh key
# preview-build.sh check-wasm
# preview-build.sh check-modules
# preview-build.sh build
#
# Builds the preview site for release.yml (master preview) and preview-release.yml (branch preview) in a job without
# deploy credentials. Reuses only exact-key cached shipping WASM and node_modules from master's cache scope (read-only
# restore, never saved here, no quick or partial-key fallback). Any miss or invalid restored artifact triggers a clean
# rebuild.
#
# `key` reads the Rust version from clock-generator-core/rust-toolchain.toml, verifies RUST_VERSION if set, and prints
# the exact shipping WASM cache key from core-cache-key.sh. When GITHUB_OUTPUT is set it writes `key=<key>` and
# `rust-version=<version>`.
#
# `check-wasm` verifies that clock-generator-ui/src/worker/core/engine_wasm_session.wasm is a non-empty regular file,
# compiles as WebAssembly with zero imports and the required session exports, and instantiates cleanly.
#
# `check-modules` verifies that node_modules is a real folder matching package-lock.json (hidden lockfile versions,
# integrity hashes, package folders, workspace link, runtime dependencies, and working tsc and vite binaries).
#
# `build` validates any restored node_modules (when MODULES_CACHE_HIT=true) and shipping WASM (when WASM_CACHE_HIT=true),
# cleanly rebuilding either on miss or validation failure, then builds the engine, type-checks the UI and bundles the
# site with Vite. If a build step fails while using cached node_modules (for example, a missing internal file inside a
# package), it wipes node_modules, runs a clean `npm ci`, and retries the JS build steps once, propagating any remaining
# failure. Pass PREVIEW_COMMIT on the command line when building a preview.
#
# Needs git, node, npm, jq and (on WASM miss or rebuild) rustup.
set -euo pipefail

usage() { sed -n '2,5s/^# /usage: /p' "$0" >&2; exit 2; }
[ $# -eq 1 ] || usage
MODE=$1

SCRIPTS=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
ROOT=$(git rev-parse --show-toplevel)
WASM_FILE="$ROOT/clock-generator-ui/src/worker/core/engine_wasm_session.wasm"

toolchain_version() {
  node -e '
const fs = require("node:fs");
const file = process.argv[1];
if (!fs.existsSync(file)) {
  console.error("Missing Rust toolchain file: " + file);
  process.exit(1);
}
const text = fs.readFileSync(file, "utf8");
let section = "";
const channels = [];
for (const raw of text.split(/\r?\n/)) {
  let line = "";
  let quote = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!quote && ch === "#") break;
    if (!quote && (ch === "\"" || ch === "\x27")) quote = ch;
    else if (quote === ch && raw[i - 1] !== "\\") quote = "";
    line += ch;
  }
  const trimmed = line.trim();
  if (!trimmed) continue;
  const header = /^\[([^\]]+)\]$/.exec(trimmed);
  if (header) {
    section = header[1].trim();
    continue;
  }
  if (section !== "toolchain") continue;
  const match = /^(?:channel|"channel"|\x27channel\x27)\s*=\s*(?:"([^"]+)"|\x27([^\x27]+)\x27)$/.exec(trimmed);
  if (match) channels.push(match[1] ?? match[2]);
}
if (channels.length !== 1 || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(channels[0])) {
  console.error("Could not read a single semver toolchain.channel from " + file);
  process.exit(1);
}
process.stdout.write(channels[0] + "\n");
' "$ROOT/clock-generator-core/rust-toolchain.toml"
}

resolved_rust_version() {
  local version
  version=$(toolchain_version) || return 1
  if [ -z "$version" ]; then
    echo "::error::Could not determine Rust version from clock-generator-core/rust-toolchain.toml." >&2
    return 1
  fi
  if [ -n "${RUST_VERSION:-}" ] && [ "$RUST_VERSION" != "$version" ]; then
    echo "::error::RUST_VERSION ($RUST_VERSION) does not match clock-generator-core/rust-toolchain.toml ($version)." >&2
    return 1
  fi
  echo "$version"
}

key() {
  if [ ! -d "$ROOT/clock-generator-core" ]; then
    echo "No clock-generator-core directory on this branch; skipping WASM cache key." >&2
    return 0
  fi
  local version wasm_key
  version=$(resolved_rust_version) || exit 1
  wasm_key=$(RUST_VERSION="$version" "$SCRIPTS/core-cache-key.sh" key wasm shipping)
  case "$wasm_key" in
    rust-core-wasm-shipping-*) ;;
    *)
      echo "::error::Unexpected WASM cache key (must be shipping): $wasm_key" >&2
      exit 1
      ;;
  esac
  echo "$wasm_key"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "key=$wasm_key" >> "$GITHUB_OUTPUT"
    echo "rust-version=$version" >> "$GITHUB_OUTPUT"
  fi
}

check_wasm() {
  node -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
const file = process.argv[1];
const fail = (why) => {
  console.error("Invalid WASM artifact (" + file + "): " + why);
  process.exit(1);
};
let stat;
try { stat = fs.lstatSync(file); } catch { fail("missing"); }
if (!stat.isFile()) fail("not a regular file");
if (stat.size <= 0) fail("empty file");
const bytes = fs.readFileSync(file);
if (!WebAssembly.validate(bytes)) fail("WebAssembly.validate failed");
let mod;
try { mod = new WebAssembly.Module(bytes); } catch (err) { fail("WebAssembly.Module failed: " + err.message); }
if (WebAssembly.Module.imports(mod).length !== 0) fail("unexpected WebAssembly imports");
const exportsMap = new Map(WebAssembly.Module.exports(mod).map((entry) => [entry.name, entry.kind]));
const required = [
  ["memory", "memory"],
  ["input_alloc", "function"],
  ["out_ptr", "function"],
  ["out_free", "function"],
  ["take_panic", "function"],
  ["open_builtin_job", "function"],
  ["open_job", "function"],
  ["run_job", "function"],
  ["close_job", "function"],
  ["job_sizes", "function"],
];
for (const [name, kind] of required) {
  if (exportsMap.get(name) !== kind) fail("missing or wrong export " + name + " (" + kind + ")");
}
try { new WebAssembly.Instance(mod, {}); } catch (err) { fail("WebAssembly.Instance failed: " + err.message); }
const digest = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12);
console.log("Verified shipping WASM (" + bytes.length + " bytes, sha256 " + digest + ")");
' "$WASM_FILE"
}

check_modules() {
  node -e '
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const root = process.argv[1];
const fail = (why) => {
  console.error("Invalid node_modules (" + root + "): " + why);
  process.exit(1);
};
const rootModules = path.join(root, "node_modules");
let stat;
try { stat = fs.lstatSync(rootModules); } catch { fail("node_modules is missing"); }
if (!stat.isDirectory()) fail("node_modules is not a real directory");
for (const rel of ["clock-generator/node_modules", "clock-generator-ui/node_modules"]) {
  const folder = path.join(root, rel);
  if (fs.existsSync(folder) || (() => { try { fs.lstatSync(folder); return true; } catch { return false; } })()) {
    const s = fs.lstatSync(folder);
    if (!s.isDirectory()) fail(rel + " is not a real directory");
  }
}
const lockPath = path.join(root, "package-lock.json");
const hiddenPath = path.join(rootModules, ".package-lock.json");
let lock, hidden;
try { lock = JSON.parse(fs.readFileSync(lockPath, "utf8")); } catch (err) { fail("cannot read package-lock.json: " + err.message); }
try {
  const hs = fs.lstatSync(hiddenPath);
  if (!hs.isFile()) fail("node_modules/.package-lock.json is not a regular file");
  hidden = JSON.parse(fs.readFileSync(hiddenPath, "utf8"));
} catch (err) {
  fail("cannot read node_modules/.package-lock.json: " + err.message);
}
if (hidden.name !== lock.name || hidden.lockfileVersion !== lock.lockfileVersion) {
  fail("hidden lockfile header does not match package-lock.json");
}
if (!hidden.packages || typeof hidden.packages !== "object" || !lock.packages || typeof lock.packages !== "object") {
  fail("lockfile packages map is missing");
}
for (const [key, entry] of Object.entries(hidden.packages)) {
  const expected = lock.packages[key];
  if (!expected) fail("unexpected installed package " + key);
  if (entry.version !== expected.version) fail("version mismatch for " + key);
  if (expected.integrity && entry.integrity !== expected.integrity) fail("integrity mismatch for " + key);
  if (!fs.existsSync(path.join(root, key, "package.json"))) fail("missing package manifest for " + key);
}
for (const [key, expected] of Object.entries(lock.packages)) {
  if (!key || expected.optional) continue;
  if (!(key in hidden.packages)) fail("missing required lockfile package " + key);
}
const wsLink = path.join(rootModules, "clock-generator");
try {
  if (fs.realpathSync(wsLink) !== fs.realpathSync(path.join(root, "clock-generator"))) {
    fail("node_modules/clock-generator does not resolve to this checkout");
  }
} catch {
  fail("node_modules/clock-generator workspace link is missing");
}
for (const ws of ["clock-generator", "clock-generator-ui"]) {
  const pkgPath = path.join(root, ws, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const req = createRequire(pkgPath);
  for (const dep of Object.keys(pkg.dependencies || {})) {
    if (dep === "clock-generator") continue;
    try { req.resolve(dep + "/package.json"); }
    catch {
      try { req.resolve(dep); }
      catch (err) { fail("cannot resolve " + dep + " from " + ws + ": " + err.message); }
    }
  }
}
try {
  createRequire(path.join(root, "clock-generator-ui", "package.json")).resolve("vite/package.json");
} catch (err) {
  fail("cannot resolve vite from clock-generator-ui: " + err.message);
}
const findBin = (candidates, name) => {
  const found = candidates.map((rel) => path.join(root, rel)).find((p) => fs.existsSync(p));
  if (!found) fail(name + " binary is missing");
  const done = spawnSync(found, ["--version"], { cwd: root, encoding: "utf8" });
  if (done.status !== 0 || !done.stdout.trim()) fail(name + " --version failed");
};
findBin(["clock-generator/node_modules/.bin/tsc", "node_modules/.bin/tsc"], "tsc");
findBin(["clock-generator-ui/node_modules/.bin/vite", "node_modules/.bin/vite"], "vite");
console.log("Verified node_modules (" + Object.keys(hidden.packages).length + " packages)");
' "$ROOT"
}

reinstall_modules() {
  rm -rf "$ROOT/node_modules" "$ROOT/clock-generator/node_modules" "$ROOT/clock-generator-ui/node_modules"
  (cd "$ROOT" && npm ci)
  check_modules
}

build_js() {
  (cd "$ROOT/clock-generator-ui" && npm run build -w clock-generator && npm run typecheck && npx --no-install vite build)
}

build() {
  local modules_source wasm_source version
  if [ -n "${SIMULATOR_BUILD:-}" ] && [ "$SIMULATOR_BUILD" != "shipping" ]; then
    echo "::error::Preview builds accept only shipping mode, not SIMULATOR_BUILD=$SIMULATOR_BUILD." >&2
    exit 1
  fi
  if [ -n "${CLOCK_CORE_WASM:-}" ]; then
    echo "::error::Preview builds do not accept CLOCK_CORE_WASM." >&2
    exit 1
  fi

  # Legacy branch cut before the root workspace lockfile: build cleanly in clock-generator-ui without root cache reuse.
  if [ ! -f "$ROOT/package-lock.json" ]; then
    echo "No root package-lock.json; building cleanly in clock-generator-ui."
    rm -rf "$ROOT/node_modules" "$ROOT/clock-generator/node_modules" "$ROOT/clock-generator-ui/node_modules"
    if [ -d "$ROOT/clock-generator-core" ]; then
      rm -rf "$WASM_FILE"
      version=$(resolved_rust_version) || exit 1
      rustup toolchain install "$version" --profile minimal --target wasm32-unknown-unknown --no-self-update
      rustup default "$version"
      wasm_source=rebuilt
    else
      wasm_source=none
    fi
    (cd "$ROOT/clock-generator-ui" && npm ci && npm run build)
    modules_source=rebuilt
  else
    if [ "${MODULES_CACHE_HIT:-}" = "true" ] && check_modules; then
      echo "Reusing cached node_modules."
      modules_source=cache
    else
      if [ "${MODULES_CACHE_HIT:-}" = "true" ]; then
        echo "Cached node_modules failed validation; reinstalling cleanly with npm ci."
      else
        echo "node_modules cache miss; installing cleanly with npm ci."
      fi
      reinstall_modules
      modules_source=rebuilt
    fi

    if [ "${WASM_CACHE_HIT:-}" = "true" ] && check_wasm; then
      echo "Reusing cached shipping WASM."
      wasm_source=cache
    else
      if [ "${WASM_CACHE_HIT:-}" = "true" ]; then
        echo "Cached shipping WASM failed validation; rebuilding cleanly from source."
      else
        echo "Shipping WASM cache miss; rebuilding cleanly from source."
      fi
      rm -rf "$WASM_FILE"
      version=$(resolved_rust_version) || exit 1
      rustup toolchain install "$version" --profile minimal --target wasm32-unknown-unknown --no-self-update
      rustup default "$version"
      (cd "$ROOT/clock-generator-ui" && npm run build:core)
      check_wasm
      wasm_source=rebuilt
    fi

    if ! build_js; then
      if [ "$modules_source" = "cache" ]; then
        echo "Build failed while using cached node_modules; reinstalling cleanly with npm ci and retrying once."
        reinstall_modules
        modules_source=rebuilt
        build_js
      else
        exit 1
      fi
    fi
  fi

  if [ "$wasm_source" = "none" ]; then
    echo "Preview build complete: node_modules=$modules_source (no Rust core)"
  else
    echo "Preview build complete: wasm=$wasm_source, node_modules=$modules_source"
  fi
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "wasm-source=$wasm_source" >> "$GITHUB_OUTPUT"
    echo "modules-source=$modules_source" >> "$GITHUB_OUTPUT"
  fi
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    if [ "$wasm_source" = "none" ]; then
      echo "Preview build inputs: node_modules from \`$modules_source\` (no Rust core)." >> "$GITHUB_STEP_SUMMARY"
    else
      echo "Preview build inputs: shipping WASM from \`$wasm_source\`, node_modules from \`$modules_source\`." >> "$GITHUB_STEP_SUMMARY"
    fi
  fi
}

case "$MODE" in
  key) key ;;
  check-wasm) check_wasm ;;
  check-modules) check_modules ;;
  build) build ;;
  *) usage ;;
esac
