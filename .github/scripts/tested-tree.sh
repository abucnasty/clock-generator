#!/usr/bin/env bash
# tested-tree.sh <repo> <sha> [<minutes>]
#
# Tells whether the tree of a commit passed test.yml on master of <repo>, so that release.yml can skip its tests.
#
# It takes the tree of <sha> (the same value as `git rev-parse <sha>^{tree}`) and looks for it in the newest 100 runs of
# test.yml for a push to master. Only such a run counts, and only with the conclusion success: it compiles the Rust core the way it
# ships and runs all tests. A pull request may have tested a quick build of the core, and a run by hand may have left tests out.
#
# With <minutes> it waits up to that long for a run that has not ended, and one minute for a run that GitHub does not list yet: a push to
# master starts test.yml and release.yml at the same time. Without it, or with 0, it looks once.
#
# It prints one line, `tested: ...` or `not tested: <reason>`, and succeeds. When GITHUB_OUTPUT is set it also writes
# `tested=true|false`; when GITHUB_STEP_SUMMARY is set it writes the line there. It fails only when GitHub cannot be
# read, while it waits only when that lasts to the end. <sha> may be a branch name or short. Needs gh, with GH_TOKEN or a gh
# login, and jq. Run it by hand, for example:
#
#   .github/scripts/tested-tree.sh abucnasty/clock-generator master
set -euo pipefail

if [ $# -lt 2 ] || [ $# -gt 3 ]; then
  echo "usage: tested-tree.sh <repo> <sha> [<minutes>]" >&2
  exit 2
fi
REPO=$1
# one look every 30 seconds
WAITS=$((${3:-0} * 2))
UNLISTED_WAITS=$((WAITS < 2 ? WAITS : 2))
read -r SHA TREE < <(gh api "repos/$REPO/commits/$2" --jq '[.sha, .commit.tree.sha] | @tsv')
[ -n "$TREE" ]

for ((look = 0; ; look++)); do
  if RUNS=$(gh api "repos/$REPO/actions/workflows/test.yml/runs?branch=master&event=push&per_page=100"); then
    # the runs on this tree, each with its state: `success`, another conclusion, or `unfinished`. The filters are applied again here: the
    # answer decides about a deployment
    FOUND=$(jq -c --arg repo "$REPO" --arg tree "$TREE" '[.workflow_runs[]
      | select(.head_commit.tree_id == $tree and .event == "push" and .head_branch == "master" and .head_repository.full_name == $repo)
      | { url: .html_url, state: (if .status == "completed" then .conclusion else "unfinished" end) }]' <<< "$RUNS")
    URL=$(jq -r 'map(select(.state == "success"))[0].url // ""' <<< "$FOUND")
    if [ -n "$URL" ]; then
      TESTED=true
      LINE="tested: the tree ${TREE:0:7} of ${SHA:0:7} passed test.yml on master, $URL"
      break
    fi
    TESTED=false
    LAST=$WAITS
    if [ "$FOUND" = '[]' ]; then
      LINE="not tested: no run of test.yml for a push to master has the tree ${TREE:0:7} of ${SHA:0:7}"
      LAST=$UNLISTED_WAITS
    else
      LINE="not tested: $(jq -r 'map("\(.url) ended \(.state)") | join(", ")' <<< "$FOUND" | sed 's/ended unfinished/has not ended/g')"
      if jq -e 'all(.state != "unfinished")' <<< "$FOUND" > /dev/null; then break; fi
    fi
    if [ "$look" -ge "$LAST" ]; then break; fi
  elif [ "$look" -ge "$WAITS" ]; then
    echo "GitHub cannot be read." >&2
    exit 1
  fi
  sleep 30
done
echo "$LINE"

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "$LINE" >> "$GITHUB_STEP_SUMMARY"
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "tested=$TESTED" >> "$GITHUB_OUTPUT"
fi
