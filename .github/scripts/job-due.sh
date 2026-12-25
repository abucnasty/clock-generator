#!/usr/bin/env bash
# job-due.sh
#
# Tells a job of test.yml whether it has anything to test: not when a pull request to master or prod changes documentation
# only. Each job asks for itself, right after its checkout, so that no job waits for another to be told. All jobs of a run
# check out the same commit, so all get the same answer, also when one of them runs again.
#
# It writes `due=true|false` to GITHUB_OUTPUT. The steps of a job run unless it is `false`: whatever this cannot tell, such as
# a checkout that is not a merge commit, is tested. When it fails, its job fails.
#
# Reads the commit that is checked out (HEAD), and GITHUB_EVENT_NAME, GITHUB_WORKFLOW and GITHUB_BASE_REF, which GitHub sets.
# A called run has those of its caller: its GITHUB_WORKFLOW is not Test. A pull request is checked out as the merge of its head
# into its base: the first parent of that commit is the base, the second the head, and the two together are what the pull
# request changes. The checkout has to hold the parents (`fetch-depth: 2`).
set -euo pipefail

answer() {
  echo "due=$1: $2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "due=$1" >> "$GITHUB_OUTPUT"; fi
  exit 0
}

if [ "$GITHUB_EVENT_NAME" != pull_request ] || [ "$GITHUB_WORKFLOW" != Test ]; then
  answer true "only a pull request can change documentation only"
fi
case ${GITHUB_BASE_REF:-} in
  master | prod) ;;
  *) answer true "the base of the pull request is neither master nor prod" ;;
esac
if ! git rev-parse --verify --quiet 'HEAD^2' > /dev/null; then
  answer true "the checkout is not a merge commit, so what the pull request changes is not known"
fi

# --no-renames lists both paths of a rename, so that moving code to a Markdown file is a change of code
CHANGED=$(git diff --name-only --no-renames 'HEAD^1' HEAD)
# documentation: Markdown anywhere, the docs/ folder of the repository and of the generator
while IFS= read -r file; do
  case $file in
    '' | *.md | docs/* | clock-generator/docs/*) ;;
    *) answer true "the pull request changes files that are not documentation, such as $file" ;;
  esac
done <<< "$CHANGED"
answer false "the pull request changes documentation only"
