#!/bin/bash
# setup.sh <worktree> [--check] [--unlink] [--no-ui] [--no-build]
#
# Gives a worktree its own node_modules: `npm ci` in its root, which installs the engine and the page from the one lock
# file (most packages into <worktree>/node_modules, those of which the engine has another version into
# <worktree>/clock-generator/node_modules), then `npm run build` in <worktree>/clock-generator (dist/, which the UI and
# the generation tests load). A checkout that still has a node_modules in each package folder, from before the one lock
# file, needs nothing special: `npm ci` empties both. It never installs through a symlink: a node_modules that is a link
# (to the main checkout's, say) is refused, and with --unlink removed with `unlink` (the link only, never what it points
# to) before the install. It refuses the main checkout itself, a worktree of a commit from before the one lock file (that
# has its own setup.sh), a worktree whose package folders are links, and a worktree with live vitest, Factorio or vite
# processes (procs.py), whose modules an install would pull away. Ends with a check, which --check prints alone.
#
#   --check     print the check only; install nothing
#   --unlink    remove a node_modules symlink (with unlink) and install a real folder in its place
#   --no-ui     the engine only: `npm ci` in <worktree>/clock-generator, which removes the page's packages if they are there
#   --no-build  skip `npm run build`
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
MAIN=$(cd "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)
W=""; CHECK=0; UNLINK=0; UI=1; BUILD=1
while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK=1 ;;
    --unlink) UNLINK=1 ;;
    --no-ui) UI=0 ;;
    --no-build) BUILD=0 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    -*) echo "setup.sh: unknown option $1" >&2; exit 2 ;;
    *) W=$1 ;;
  esac
  shift
done
die() { echo "setup.sh: $*" >&2; exit 1; }
[ -n "$W" ] || die "usage: setup.sh <worktree> [--check] [--unlink] [--no-ui] [--no-build]"
[ -d "$W" ] || die "no folder $W"
W=$(cd "$W" && pwd -P)
[ "$W" != "$MAIN" ] || die "$W is the main checkout; its node_modules are shared with older worktrees by link, set it up by hand when no session uses it"
top=$(git -C "$W" rev-parse --show-toplevel 2>/dev/null) || die "$W is not a git worktree"
[ "$(cd "$top" && pwd -P)" = "$W" ] || die "$W is not the top of a worktree (that is $top)"
[ -f "$W/package-lock.json" ] || die "$W has no package-lock.json in its root: its commit is from before the one lock file. Run its own clock-generator/scripts/worktree/setup.sh"

# where npm may put packages, also those of an install from before the one lock file
FOLDERS="node_modules clock-generator/node_modules clock-generator-ui/node_modules"

# the version of package $2 as code in folder $1 loads it, or nothing
version() { node -p 'const r = require("node:module").createRequire(process.argv[1] + "/"); r(process.argv[2] + "/package.json").version' "$W/$1" "$2" 2>/dev/null; }

check() {
  local bad=0 nm v link
  echo "== check of $W ($(git -C "$W" rev-parse --short HEAD) $(git -C "$W" rev-parse --abbrev-ref HEAD))"
  [ -d "$W/node_modules" ] || { echo "   BAD  node_modules is missing"; bad=1; }
  for nm in $FOLDERS; do
    if [ -L "$W/$nm" ]; then echo "   BAD  $nm is a symlink to $(readlink "$W/$nm")"; bad=1
    elif [ -d "$W/$nm" ]; then
      if [ "$(cd "$W/$nm" && pwd -P)" = "$W/$nm" ]; then echo "   ok   $nm is the worktree's own folder"
      else echo "   BAD  $nm resolves to $(cd "$W/$nm" && pwd -P)"; bad=1; fi
    fi
  done
  if [ -e "$W/clock-generator-ui/node_modules/clock-generator" ]; then
    echo "   BAD  clock-generator-ui/node_modules is from before the one lock file"; bad=1
  fi
  v=$(version clock-generator vitest)
  if [ -n "$v" ]; then echo "   ok   vitest $v"; else echo "   BAD  no vitest for clock-generator"; bad=1; fi
  if [ "$BUILD" = 1 ]; then
    if [ -f "$W/clock-generator/dist/index.js" ]; then echo "   ok   clock-generator/dist is built"
    else echo "   BAD  clock-generator/dist/index.js is missing (npm run build)"; bad=1; fi
  fi
  if [ "$UI" = 1 ]; then
    link="$W/node_modules/clock-generator"
    if [ -e "$link" ] && [ "$(cd "$link" && pwd -P)" = "$W/clock-generator" ]; then
      echo "   ok   node_modules/clock-generator -> this worktree's engine ($(readlink "$link"))"
    else echo "   BAD  node_modules/clock-generator does not resolve to $W/clock-generator"; bad=1; fi
    v=$(version clock-generator-ui vite)
    if [ -n "$v" ]; then echo "   ok   vite $v for the page"; else echo "   BAD  the page's packages are missing (an npm ci in clock-generator removes them): npm ci in the root"; bad=1; fi
    # Several checkouts share the browsers: without the variable, an install removes those of other Playwright versions
    if [ -n "$(version clock-generator-ui playwright)" ]; then echo "   ok   playwright is installed (npm run test:browser also needs its browser: PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright install chromium)"
    else echo "   note playwright is not installed: npm run test:browser fails here; CI runs it"; fi
  fi
  local changed
  changed=$(git -C "$W" status --porcelain -- package-lock.json package.json clock-generator/package.json clock-generator-ui/package.json)
  if [ -n "$changed" ]; then echo "   BAD  package files changed: $changed"; bad=1; else echo "   ok   package.json files and package-lock.json unchanged"; fi
  echo "   node $(node --version), npm $(npm --version) (CI uses npm 11.19.0; npm ci writes no lockfile)"
  [ "$bad" = 0 ] && echo "== ready" || echo "== NOT ready"
  return $bad
}

if [ "$CHECK" = 1 ]; then check; exit $?; fi

for pkg in clock-generator clock-generator-ui; do
  [ -d "$W/$pkg" ] || die "no $pkg in $W"
  [ ! -L "$W/$pkg" ] || die "$W/$pkg is a symlink; refusing"
  [ "$(cd "$W/$pkg" && pwd -P)" = "$W/$pkg" ] || die "$W/$pkg resolves outside the worktree; refusing"
done
live=$(python3 "$HERE/procs.py" --worktree "$W")
if [ -n "$live" ]; then
  echo "$live"
  die "processes of this worktree are running (above); stop them first (scripts/worktree/orphans.sh $W --kill)"
fi
for nm in $FOLDERS; do
  if [ -L "$W/$nm" ]; then
    if [ "$UNLINK" = 1 ]; then
      echo "== $nm is a symlink to $(readlink "$W/$nm"): removing the link only (unlink)"
      unlink "$W/$nm" || die "could not unlink $W/$nm"
    else
      die "$nm is a symlink to $(readlink "$W/$nm"); npm ci through it would empty its target. Rerun with --unlink to replace the link with the worktree's own folder"
    fi
  fi
done
# the last guard before the install, which empties all three: each is absent or a real folder inside this worktree
for nm in $FOLDERS; do
  [ ! -L "$W/$nm" ] || die "$nm is still a symlink; not installing"
  if [ -e "$W/$nm" ]; then [ "$(cd "$W/$nm" && pwd -P)" = "$W/$nm" ] || die "$nm resolves outside the worktree; not installing"; fi
done

run() { echo "== ($1) $2"; (cd "$W/$1" && eval "$2") || die "$2 failed in $1"; }
if [ "$UI" = 1 ]; then run . "npm ci --no-audit --no-fund"; else run clock-generator "npm ci --no-audit --no-fund"; fi
[ "$BUILD" = 1 ] && run clock-generator "npm run build"
check
