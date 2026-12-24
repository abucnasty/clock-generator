#!/usr/bin/env bash
# create-release.sh <version> <sha>
#
# Makes the tag v<version> at the commit <sha> and its GitHub release, with the section of the version in CHANGELOG.md of
# that commit as the notes. The `release` job of release.yml runs it on a push to `prod`.
#
# GitHub refuses the token of a workflow when the workflow files of <sha> differ from those on master. Then run it by hand,
# in a clone with a gh login, and deploy the release:
#
#   git fetch origin prod
#   .github/scripts/create-release.sh 0.35.0 <sha of the merge into prod>
#   gh workflow run release.yml --ref prod
#
# <sha> is a full commit hash that the clone has. Needs git, and gh with GH_TOKEN or a gh login.
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: create-release.sh <version> <sha>" >&2
  exit 2
fi
VERSION=$1
SHA=$2

COMMITTED=$(git show "$SHA:clock-generator/package.json" | sed -n 's/^  "version": "\(.*\)",\{0,1\}$/\1/p')
if [ "$COMMITTED" != "$VERSION" ]; then
  echo "::error::${SHA:0:7} has clock-generator $COMMITTED, not $VERSION" >&2
  exit 1
fi
NOTES=$(git show "$SHA:CHANGELOG.md" | awk -v version="$VERSION" 'index($0, "## [" version "]") == 1 { found = 1; next } /^## \[/ { found = 0 } found { print }')
if [ -z "${NOTES//[[:space:]]/}" ]; then
  echo "::error::CHANGELOG.md has no section for $VERSION" >&2
  exit 1
fi
if ! gh release create "v$VERSION" --title "v$VERSION" --notes "$NOTES" --target "$SHA"; then
  echo "::error::v$VERSION was not released, and nothing was deployed. If the workflow files of ${SHA:0:7} differ from those on master, GitHub refuses a workflow's token. Run by hand in a clone: git fetch origin prod && .github/scripts/create-release.sh $VERSION $SHA && gh workflow run release.yml --ref prod" >&2
  exit 1
fi
