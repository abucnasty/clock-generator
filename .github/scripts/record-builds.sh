#!/usr/bin/env bash
# record-builds.sh
#
# Tells a record job of test.yml which recorded builds this pull request generates: `all`, or `pull-request`, which is all but the
# builds of clock-generator/ci/after-merge-builds.json. Those take the longest, and a push to master checks them after the merge.
# A pull request into master leaves them out unless it changes the record of one of them: a new record is checked before it is merged.
# A pull request into prod generates all, because a release goes out from its merge.
#
# It writes `builds=all|pull-request` to GITHUB_OUTPUT. Whatever this cannot tell, such as a checkout that is not a merge
# commit, generates all. When it fails, its job fails. Each job asks for itself, and all jobs of a run check out the same commit, so
# all get the same answer, as with job-due.sh, which says how the merge commit of a pull request is read.
#
# Reads the commit that is checked out (HEAD, with its parents: `fetch-depth: 2`), and GITHUB_EVENT_NAME, GITHUB_WORKFLOW and
# GITHUB_BASE_REF. Needs jq.
set -euo pipefail

answer() {
  echo "builds=$1: $2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "builds=$1" >> "$GITHUB_OUTPUT"; fi
  exit 0
}

if [ "$GITHUB_EVENT_NAME" != pull_request ] || [ "$GITHUB_WORKFLOW" != Test ] || [ "${GITHUB_BASE_REF:-}" != master ]; then
  answer all "only a pull request into master leaves a build to the check after the merge"
fi
if ! git rev-parse --verify --quiet 'HEAD^2' > /dev/null; then
  answer all "the checkout is not a merge commit, so what the pull request changes is not known"
fi

ROOT=$(git rev-parse --show-toplevel)
KEYS=$(jq -er '.[]' "$ROOT/clock-generator/ci/after-merge-builds.json")
# --no-renames lists both paths of a rename; paths are from the root of the repository, whatever the folder of the step
CHANGED=$(git diff --name-only --no-renames 'HEAD^1' HEAD)
while IFS= read -r key; do
  if grep -qxF "clock-generator/record/$key.json" <<< "$CHANGED"; then
    answer all "the pull request changes the record of $key"
  fi
done <<< "$KEYS"
answer pull-request "left to the check of master after the merge: $(paste -sd ' ' <<< "$KEYS")"
