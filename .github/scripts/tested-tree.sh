#!/usr/bin/env bash
# tested-tree.sh <repo> <sha> <master|prod> [<minutes>]
#
# Tells whether the tree of a commit that was pushed to master or prod of <repo> already passed test.yml with the Rust core compiled
# the way it ships, so that release.yml can skip its tests. It takes the tree of <sha> (the same value as `git rev-parse <sha>^{tree}`).
#
# master: a run of test.yml for a push to master, among the newest 100, with that tree and the conclusion success. A pull request into
# master does not count, because it may have tested a quick build of the core, nor does a run by hand, which may have left tests out. With
# <minutes> it waits up to that long for a run that has not ended, and one minute for a run that GitHub does not list yet: a push
# to master starts test.yml and release.yml at the same time. Without it, or with 0, it looks once.
#
# prod: a pull request into prod that passed. The `docs` job of test.yml uploads an artifact `tested-shipping-tree-<tree>`, where
# <tree> is the tree of the merge commit under test, only in a run that started with the base prod and compiled the shipping way.
# So the artifact tells what the run was, also when the base of the pull request changed since: GitHub gives the base of today only. It
# counts only when
#   - it is not expired;
#   - its run is .github/workflows/test.yml, on the event pull_request, with the conclusion success;
#   - the head repository of that run is <repo>. A run from a fork may have changed the workflow and uploaded an artifact
#     that is not true: it is never trusted.
# A run without tests because the pull request changed documentation only counts: it passed under that rule. It never waits.
#
# It prints one line, `tested: ...` or `not tested: <reason>`, and succeeds. When GITHUB_OUTPUT is set it also writes
# `tested=true|false`; when GITHUB_STEP_SUMMARY is set it writes the line there. It fails only when GitHub cannot be
# read, while it waits only when that lasts to the end. <sha> may be a branch name or short. Needs gh, with GH_TOKEN or a gh
# login, and jq. Run it by hand, for example:
#
#   .github/scripts/tested-tree.sh abucnasty/clock-generator prod prod
set -euo pipefail

usage() { echo "usage: tested-tree.sh <repo> <sha> <master|prod> [<minutes>]" >&2; exit 2; }
if [ $# -lt 3 ] || [ $# -gt 4 ]; then usage; fi
REPO=$1
case $3 in master | prod) ;; *) usage ;; esac
read -r SHA TREE < <(gh api "repos/$REPO/commits/$2" --jq '[.sha, .commit.tree.sha] | @tsv')
[ -n "$TREE" ]
TESTED=false

on_master() {
  # one look every 30 seconds
  local waits=$(($1 * 2)) look last runs found url
  for ((look = 0; ; look++)); do
    if runs=$(gh api "repos/$REPO/actions/workflows/test.yml/runs?branch=master&event=push&per_page=100"); then
      # the runs on this tree, each with its state: `success`, another conclusion, or `unfinished`. The filters are applied again here:
      # the answer decides about a deployment
      found=$(jq -c --arg repo "$REPO" --arg tree "$TREE" '[.workflow_runs[]
        | select(.head_commit.tree_id == $tree and .event == "push" and .head_branch == "master" and .head_repository.full_name == $repo)
        | { url: .html_url, state: (if .status == "completed" then .conclusion else "unfinished" end) }]' <<< "$runs")
      url=$(jq -r 'map(select(.state == "success"))[0].url // ""' <<< "$found")
      if [ -n "$url" ]; then
        TESTED=true
        LINE="tested: the tree ${TREE:0:7} of ${SHA:0:7} passed test.yml on master, $url"
        return
      fi
      last=$waits
      if [ "$found" = '[]' ]; then
        LINE="not tested: no run of test.yml for a push to master has the tree ${TREE:0:7} of ${SHA:0:7}"
        last=$((waits < 2 ? waits : 2))
      else
        LINE="not tested: $(jq -r 'map("\(.url) ended \(.state)") | join(", ")' <<< "$found" | sed 's/ended unfinished/has not ended/g')"
        if jq -e 'all(.state != "unfinished")' <<< "$found" > /dev/null; then return; fi
      fi
      if [ "$look" -ge "$last" ]; then return; fi
    elif [ "$look" -ge "$waits" ]; then
      echo "GitHub cannot be read." >&2
      exit 1
    fi
    sleep 30
  done
}

in_release_pull_request() {
  local name=tested-shipping-tree-$TREE artifacts ids id run why
  LINE="not tested: no artifact $name: no pull request of $REPO into prod tested the tree of ${SHA:0:7}"
  artifacts=$(gh api "repos/$REPO/actions/artifacts?name=$name&per_page=100")
  # newest first
  ids=$(jq -r --arg name "$name" '.artifacts | map(select(.expired == false and .name == $name)) | sort_by(.created_at) | reverse | .[].workflow_run.id' <<< "$artifacts")
  for id in $ids; do
    run=$(gh api "repos/$REPO/actions/runs/$id")
    # the path may carry the ref the workflow was read at: .github/workflows/test.yml@refs/...
    why=$(jq -r --arg repo "$REPO" '
      if (.path | split("@")[0]) != ".github/workflows/test.yml" then "its workflow is \(.path), not test.yml"
      elif .event != "pull_request" then "its event is \(.event), not pull_request"
      elif .conclusion != "success" then "its conclusion is \(.conclusion // "not final"), not success"
      elif .head_repository.full_name != $repo then "its head repository is \(.head_repository.full_name), not \($repo)"
      else "" end' <<< "$run")
    if [ -z "$why" ]; then
      TESTED=true
      LINE="tested: the tree ${TREE:0:7} of ${SHA:0:7} passed test.yml in a pull request into prod, $(jq -r .html_url <<< "$run")"
      return
    fi
    LINE="not tested: $name of run $id is not trusted: $why"
  done
}

case $3 in
  master) on_master "${4:-0}" ;;
  prod) in_release_pull_request ;;
esac
echo "$LINE"

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "$LINE" >> "$GITHUB_STEP_SUMMARY"
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "tested=$TESTED" >> "$GITHUB_OUTPUT"
fi
