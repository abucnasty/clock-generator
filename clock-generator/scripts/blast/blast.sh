#!/bin/bash
# blast.sh: the blast radius of an engine change (sample configs and modelled fluid fixtures by default; BLAST_GROUPS also selects
# pickup, over-hood, front, blocked-output, container and variant fixtures; every
# alternative's exported clock hashed), from any worktree.
#
#   blast.sh run <worktree> <out> [-n N] [--no-store] [--no-build] [--full]
#                                           generates into <out> (resumable: done jobs stay, stale claims are freed);
#                                           --full and --no-store do nothing: they are accepted for the callers that still give them
#   blast.sh run <worktree> <out> --log [-n N] [--no-store] [--no-build]
#                                           also writes the maker log: <out>/maker-log/<job>.jsonl, one JSON line an event, one file a job: what each
#                                           maker made, the clocks it listed with their windows, and why clocks were dropped (MAKER-LOG.md has the
#                                           schema). Off by default; the job file reports the generation's loop work in both modes, and the record is unchanged. The
#                                           switch is BLAST_LOG=1, which the option sets. A folder that holds jobs made without a log is refused
#   blast.sh run <worktree> <out> --repeat-check [-n N] [--no-store] [--no-build]
#                                           the maker log (--log) with the repeat check of each listed clock that holds on one copy: the clock is run
#                                           again on its windows narrowed to the ticks its run needed (event repeat_check, MAKER-LOG.md). The switch is
#                                           BLAST_REPEAT_CHECK=1, which the option sets with BLAST_LOG=1. It runs clocks the generation does not run, so
#                                           a job takes longer; it changes no job file and no record file, and the key does not hold it
#   blast.sh run <worktree> <out> --stages full|improve [--coverage deeper-as-today|exhaustive] [-n N] [--no-store] [--log] [--no-build]
#                                           the staged generation (generateStaged, src/crafting/alternatives/staged.ts) with every per-job option, in place of
#                                           generateClockAlternatives; a coverage left out is deeper-as-today, which runs today's fresh deeper run
#                                           (overrides.search_for_fewer_wake_ups). The job files keep the legacy fields under their keys, so compare and
#                                           record check read them as they read any job, and add `staged`: the manifest and the tick ledger by layer and
#                                           pass, and with exhaustive the waits and the comparison of picks. With --log the maker log holds the staged events too (MAKER-LOG.md). The flags are the only switch: the
#                                           variables they set (CLOCK_STAGES, CLOCK_COVERAGE, CLOCK_STAGED_POLICY) are ignored when the caller sets them, and
#                                           key.py keys them with the policy version. Not with BLAST_OVERRIDES. `--stages improve` runs resumeStaged(config,
#                                           "improve") instead, a fresh Improve: deeper-as-today under the stage's name, with no --coverage
#   blast.sh run <worktree> <out> --dump <folder> [-n N] [--no-store] [--no-build]
#                                           also writes the whole result of each job to <folder>/<job>.result.json.zst (BLAST_DUMP): canonical JSON, zstd,
#                                           for a comparison of two runs by value (an undefined value and a number that is not finite are kept). It changes no
#                                           job file, so the key does not hold it
#   blast.sh run <worktree> <out> --explore [-n N] [--no-store] [--no-build]
#                                           the explore mode (CLOCK_EXPLORE=1, which works on every command that generates): the engine is asked for the explored
#                                           strategies as well (`explore_strategies`), and each job file also holds `explored`: the selected clock and the best
#                                           explored one with the strategy, verdict and wake-ups a minute of each, and whether the explored one beats the selected
#                                           one. The selection is the shipped strategies' either way
#   blast.sh run <worktree> <out> --shard I/N [-n N] [--no-store] [--no-build]
#                                           generates only shard I of N of the jobs (1-based; shard.py: the job list dealt out by each job's
#                                           measured CI seconds, ci/record-durations.json, so that the shards finish together), the way CI
#                                           runs the record check on N runners. <out> then holds the shard's job files, its
#                                           _jobs.json and _shard.json; `shard.py merge <whole> <out of shard 1> ...` joins the N shards
#                                           into the folder `record check` reads. `shard.py plan` prints the split
#   blast.sh run <worktree> <out> --builds all|pull-request|after-merge [--shard I/N] [-n N] [--no-store] [--no-build]
#                                           which of the jobs to generate: all (the default), all but the jobs that ci/after-merge-builds.json names
#                                           (pull-request), or those jobs alone (after-merge). CI leaves them out of a pull request into master and
#                                           checks them on master after the merge. Give `shard.py merge` and `record check` the same --builds.
#                                           `shard.py merge <whole> <out of each part>` without --builds joins a pull-request run and an after-merge
#                                           run into the folder of a whole run, for `record write` and `record check`
#   blast.sh compare [--map f] <before> <after> [--json f]   compare.py (two jobs folders; --map: a rename map, `old-key new-key` a line, applied to before's jobs, with the renamed jobs' config hashes compared): the clocks, and the results digest
#                                           (every job file's results_sha256: what the clock hash leaves out) per job and component;
#                                           exits 1, naming the side, when either side has no jobs
#   blast.sh same <a> <b>                   whether two jobs folders hold the same results, job by job (the
#                                           job's seconds, the property module's `properties` and the seconds of its checks are
#                                           timing, not results); exits 1, naming the side, when either side has no jobs
#   blast.sh record write <jobs> [--dir D]  writes the record (clock-generator/record/, one small JSON per job: the selected clock and every
#                                           alternative, record.py) from a jobs folder of a run of all eight groups
#                                           (BLAST_GROUPS=config,pickup,overhood,front,blocked,containers,variants,fluid)
#   blast.sh record check [--map f] [--dir D] [--summary f] [--allow-unchecked] [--builds all|pull-request|after-merge] <jobs>
#                                           regenerates the records from <jobs> and compares them with the committed ones field by field:
#                                           a table of job, field, before, after; exits 1 on any difference (--map: a rename map as in
#                                           `compare`, applied to the committed records); then the properties of the run (the job files'
#                                           `properties`, tests/game/builds/record-properties.ts: seven properties on every alternative of every job,
#                                           judged where the results are made): a table of job, property, alternative and the values, exit 1 on any
#                                           problem, and on a job with none of them (a run from before the module; --allow-unchecked lists such jobs and goes on); then the per-job checks (the job files'
#                                           `checks`, tests/game/builds/record-job-checks.ts: what a test of the build used to check on the result and
#                                           the record does not hold): a table of job, check and the expected and actual values, exit 1 on any failure, judged like the properties;
#                                           then the simulated ticks against ci/record-ticks.json, which only warns (ticks.py; `record.py ticks` writes the file).
#                                           --builds: the jobs the run was told to generate; only a job it was told to leave out may be missing
#
# The worktree may be another checkout than this script's: blast.blastrun.ts, blast.digest.ts, blast.slot.mjs and the vitest config beside this
# script are copied into its tests/game/builds/.scratch/ (gitignored) and run there, so a worktree from before these
# scripts can be measured too. A run refuses, naming the variable, when the environment holds a CLOCK_* or CORE_* variable that key.py has on no list.
#
# Env: BLAST_DURATIONS (the durations --shard deals out by, default ci/record-durations.json), BLAST_GROUPS, BLAST_SKIP (jobs to leave out; none by default), BLAST_ONLY (run only these jobs, by ConfigPaths name; the run is complete, and exits 0, when every listed job is done), BLAST_SETUP (comma list of setup files from clock-generator/, e.g. a rule patch), BLAST_CACHE (the folder of the order file and the temporary files below, default
# <main checkout>/clock-generator/.scratch/blast-cache, shared by every worktree of the repository), BLAST_LOCK (a file
# that lets the blasts which name it generate one at a time; by default a blast locks <out>/.generate.lock, its own output
# folder, so two blasts started side by side both run: the guard admits a job by its memory, and two blasts of -n 4 peaked at
# 4.55 and 4.20 GiB side by side. Before, one lock of the cache made every second blast on the host wait, because memory ran out
# with two at once on 2026-10-23).
# Temporary files (the folder of the job list that --shard deals out) are made under the cache, never in /tmp or TMPDIR.
# A run takes <out>/.lock (cache.py lock: made by the mkdir system call, so one of two blasts of one folder generates and the
# other stops, naming it; the lock of a blast that is gone is taken over).
# The N processes start together and take the jobs slowest first, each by claiming it (<out>/.claims/<job>, a folder only one
# process can make) and writing a line to <out>/.logs/claims.log. After the run, `cache.py claims` stops the command unless every
# listed job has one claim and one job file and no job was claimed twice. The order: the seconds each job took in the last
# complete run here (<cache>/durations/core.json, written after every
# complete run but a subset (BLAST_ONLY, --shard), one under BLAST_SETUP or BLAST_OVERRIDES, and one slowed by --log,
# --repeat-check or --explore); without that file, ci/record-durations.json.
# Delete the file to go back to the CI order. The order never changes a job file or the job list.
# Needs the worktree's own node_modules (scripts/worktree/setup.sh). N defaults to 4: each process is one vitest run
# and one fork worker on one core, and the 53 jobs of the default groups peak at about 2.8 GiB with 4 (0.24.0), inside the
# 4.5 GiB at which a 5 GiB guard cap throttles; keep the machine's total in mind when other sessions run.
#
# Build the native simulator with npm run build:core-addon before a run. The state of a run folder includes the Rust
# sources and the add-on loaded by Node (key.py).
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
# the main checkout: the parent of the repository's common git folder, the same from every worktree
MAIN=$(cd "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)
CACHE=${BLAST_CACHE:-$MAIN/clock-generator/.scratch/blast-cache}
SCRATCH=tests/game/builds/.scratch
TEST=$SCRATCH/blast.blastrun.ts
die() { echo "blast.sh: $*" >&2; exit 1; }
say() { echo "== $*"; }

worktree() {
  [ -n "${1:-}" ] && [ -d "$1/clock-generator" ] || die "not a worktree with clock-generator/: ${1:-<none>}"
  W=$(cd "$1" && pwd -P); E="$W/clock-generator"
  # npm puts vitest in the engine's folder or, when the page has the same version, in the root's
  VITEST="$E/node_modules/.bin/vitest"; [ -x "$VITEST" ] || VITEST="$W/node_modules/.bin/vitest"
  [ -x "$VITEST" ] || die "no vitest for $E: run scripts/worktree/setup.sh $W"
  local nm
  for nm in "$W/node_modules" "$E/node_modules"; do
    [ -L "$nm" ] && echo "blast.sh: warning: $nm is a symlink ($(readlink "$nm")); give the worktree its own (setup.sh --unlink)" >&2
  done
  git -C "$W" check-ignore -q "$E/$SCRATCH/x.ts" || die "$E/$SCRATCH is not gitignored in this worktree; refusing to write there"
  mkdir -p "$E/$SCRATCH"
  cp "$HERE/blast.blastrun.ts" "$E/$TEST" \
    && cp "$HERE/blast.digest.ts" "$E/$SCRATCH/blast.digest.ts" \
    && cp "$HERE/blast.slot.mjs" "$E/$SCRATCH/blast.slot.mjs" \
    && cp "$HERE/vitest.dist.config.ts" "$E/$SCRATCH/vitest.scratch-dist.config.ts" || die "could not copy the blast test into $E/$SCRATCH"
}

# writes the job list as the built engine makes it into $1/_jobs.json, its log into $2 (the pass also checks that dist/ is not stale)
list_jobs() {
  (cd "$E" && env -u CLOCK_PROOF_PHASES NO_COLOR=1 SCRATCH_INCLUDE=$TEST SCRATCH_SETUP="${BLAST_SETUP:-}" BLAST_MODE=jobs BLAST_OUT="$1" \
    "$VITEST" run --config $SCRATCH/vitest.scratch-dist.config.ts > "$2" 2>&1) && [ -f "$1/_jobs.json" ]
}

# this shard's jobs, by name, as BLAST_ONLY takes them, and its job list in $1; every shard computes the whole split from the same two files
choose_shard() {
  mkdir -p "$CACHE" && KEYDIR=$(mktemp -d "$CACHE/.blast-key.XXXXXX") || { echo "blast.sh: could not make a folder under $CACHE" >&2; return 1; }
  trap 'rm -rf "$KEYDIR"' EXIT
  list_jobs "$KEYDIR" "$1/.logs/jobs-pass.log" || { echo "blast.sh: the job-list pass of the built engine failed ($1/.logs/jobs-pass.log)" >&2; return 1; }
  BLAST_ONLY=$(python3 "$HERE/shard.py" select "$KEYDIR/_jobs.json" "${BLAST_DURATIONS:-$HERE/../../ci/record-durations.json}" "$SHARD" --builds "$BUILDS" \
    --write "$1/_shard.json" --list "$1/_jobs.json") || return 1
  export BLAST_ONLY
  say "shard $SHARD of the builds '$BUILDS': $(echo "$BLAST_ONLY" | tr ',' '\n' | wc -l) jobs"
}

# generates every job of the list into $1 with $2 processes
generate() {
  local out=$1 n=$2 build=$3 i missing
  mkdir -p "$out/.claims" "$out/.logs"
  # the folder's lock, made by the mkdir system call (cache.py lock), not the mkdir program: one taker wins, a stale lock is taken over
  python3 "$HERE/cache.py" lock "$out" $$ || exit 1
  # the folder holds jobs of one engine state only: a resume on another refuses
  local setup=() f state
  for f in $(echo "${BLAST_SETUP:-}" | tr ',' ' '); do setup+=("$E/$f"); done
  state=$(python3 "$HERE/key.py" --state "$W" ${setup[@]+"${setup[@]}"}) || { rm -rf "$out/.lock"; die "key.py --state failed"; }
  if [ -f "$out/.engine-state" ] && [ "$(cat "$out/.engine-state")" != "$state" ] && ls "$out"/*.json > /dev/null 2>&1; then
    rm -rf "$out/.lock"
    die "$out holds jobs of another engine state (the worktree or BLAST_SETUP changed since); use a fresh folder"
  fi
  echo "$state" > "$out/.engine-state"
  # the keyed environment the folder's jobs are made under, for a reader (a resume under another refused above)
  python3 "$HERE/key.py" --env > "$out/.env.json" || { rm -rf "$out/.lock"; die "key.py --env failed"; }
  # a claim without its job file was left by a process that stopped: free it
  for c in "$out"/.claims/*; do [ -d "$c" ] && [ ! -f "$out/$(basename "$c").json" ] && rmdir "$c"; done
  # and a job file it was writing when it stopped (`cache.py claims` refuses one left after a run)
  rm -f "$out"/.*.json.*.tmp
  if [ "$build" = 1 ]; then say "npm run build ($E)"; (cd "$E" && npm run --silent build) || { rm -rf "$out/.lock"; die "npm run build failed"; }; fi
  # the job list as the built engine makes it, for the processes below and for the check that dist/ is not stale. It is the
  # list of BLAST_ONLY (and BLAST_GROUPS, BLAST_SKIP) when one is set: a deliberate subset is complete when its jobs are done.
  # A list made under another BLAST_ONLY is made again. A shard's list is its part of the whole list, which is made once
  if [ -n "$SHARD" ]; then choose_shard "$out" || { rm -rf "$out/.lock"; exit 1; }; fi
  if [ -f "$out/_jobs.json" ] && [ "$(python3 -c "import json,sys; print(','.join(json.load(open(sys.argv[1])).get('only') or []))" "$out/_jobs.json")" != "${BLAST_ONLY:-}" ]; then
    rm -f "$out/_jobs.json"
  fi
  if [ ! -f "$out/_jobs.json" ]; then
    list_jobs "$out" "$out/.logs/jobs-pass.log" || { rm -rf "$out/.lock"; die "the job-list pass of the built engine failed ($out/.logs/jobs-pass.log)"; }
  fi
  # the jobs of the list that have no result yet; if the change reaches few, no more processes than jobs
  missing=$(python3 "$HERE/cache.py" missing "$out" "$out/_jobs.json")
  [ "$missing" -ge "$n" ] || n=$missing
  if [ "$n" -gt 0 ]; then
    # the lock of this folder's own, so that two blasts side by side each run (the guard admits a job by its memory); BLAST_LOCK
    # makes blasts that name the same file generate one at a time, as every blast did when memory ran out on 2026-10-23
    local lock=${BLAST_LOCK:-$out/.generate.lock}
    mkdir -p "$(dirname "$lock")"; exec 9>"$lock"
    if ! flock -n 9; then say "waiting for another blast's generation to end"; flock 9; fi
  else say "no job to generate"; fi
  # the order the processes take the jobs in: the seconds each took in the last complete blast here in the same mode, where
  # there is one (written below); else ci/record-durations.json. It changes when a job starts, not what it makes
  local mode=core order="$CACHE/durations/core.json" ordered=""
  if [ -n "$order" ] && [ -f "$order" ]; then ordered=$order; say "order: the seconds of the last blast in $mode mode ($order)"
  else say "order: ci/record-durations.json"; fi
  say "generating $missing jobs into $out with $n processes (logs in $out/.logs/)"
  PIDS=()
  set -m
  trap 'echo "blast.sh: stopping"; for p in ${PIDS[@]+"${PIDS[@]}"}; do kill -TERM -- -$p 2>/dev/null; done; wait; rm -rf "$out/.lock"; exit 130' INT TERM
  rm -f "$out/.drained" "$out/.logs/claims.log"
  # the slots start together: a claim is a folder that only one process can make (mkdir), so no two processes take one job;
  # `cache.py claims` checks it after the run
  for i in $(seq 1 "$n"); do
    # each of the n slots runs one Vitest that makes a job after another, each in a fork of its own (blast.slot.mjs), until none is left. A failure
    # ends it and the slot starts it again; three failures in a row, with no job made between them, end the slot
    (fails=0; made="$out/.logs/proc$i.made"
     while [ ! -e "$out/.drained" ] && [ "$fails" -lt 3 ]; do
       rm -f "$made"
       if (cd "$E" && env -u CLOCK_PROOF_PHASES NO_COLOR=1 SCRATCH_INCLUDE=$TEST SCRATCH_SETUP="${BLAST_SETUP:-}" BLAST_MODE=generate BLAST_ONE=1 \
             BLAST_OUT="$out" BLAST_CLAIMS="$out/.claims" BLAST_LEDGER="$out/.logs/claims.log" BLAST_ORDER="$ordered" BLAST_MADE="$made" \
             node $SCRATCH/blast.slot.mjs) >> "$out/.logs/proc$i.log" 2>&1
       then fails=0; elif [ -e "$made" ]; then fails=1; else fails=$((fails + 1)); fi
     done
     rm -f "$made"
     [ "$fails" -lt 3 ]) &
    PIDS+=($!)
  done
  local failed=0
  for p in ${PIDS[@]+"${PIDS[@]}"}; do wait "$p" || failed=$((failed + 1)); done
  set +m; trap - INT TERM
  rm -rf "$out/.lock"
  [ "$failed" = 0 ] || echo "blast.sh: $failed of $n processes failed (see $out/.logs/)" >&2
  local claimed=0
  python3 "$HERE/cache.py" claims "$out" || claimed=1
  python3 "$HERE/cache.py" complete "$out" && [ "$claimed" = 0 ] || return 1
  # the seconds of this run for the next one's order: a whole run of every job as a blast makes it, not a subset, a shard, nor one
  # slowed by the maker log or the explore mode
  if [ -n "$order" ] && [ -z "${BLAST_ONLY:-}" ] && [ -z "${BLAST_SETUP:-}" ] && [ -z "${BLAST_OVERRIDES:-}" ] \
    && [ "${BLAST_LOG:-}" != 1 ] && [ "${CLOCK_EXPLORE:-}" != 1 ] && [ -z "${BLAST_DUMP:-}" ] && [ -z "${CLOCK_STAGES:-}" ]; then
    python3 "$HERE/cache.py" seconds "$out" "$order" || echo "blast.sh: could not write the seconds of this run to $order" >&2
  fi
  return 0
}

cmd=${1:-}; shift || true
case "$cmd" in run|compare|same|record) ;; *) sed -n '2,/^set -u/{/^#/p;}' "$0"; [ -z "$cmd" ] || echo "blast.sh: unknown command $cmd" >&2; exit 2 ;; esac
# the staged generation's switches come from --stages and --coverage only, never from the caller's environment
for v in CLOCK_STAGES CLOCK_COVERAGE CLOCK_STAGED_POLICY; do
  [ -z "${!v+x}" ] || echo "blast.sh: $v was set in the environment and is ignored; use --stages and --coverage" >&2
  unset "$v"
done
STAGES=""; COVERAGE=""
ALLOW=""; SHARD=""; BUILDS=""; N=4; BUILD=1; MAP=""; RDIR=""; SUMMARY=""; ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    -n) N=$2; shift ;;
    --full|--no-store) ;; # nothing to turn off: accepted for the callers that still give them
    --explore) export CLOCK_EXPLORE=1 ;;
    --stages) [ $# -ge 2 ] || die "--stages takes full or improve"; STAGES=$2; shift ;;
    --coverage) [ $# -ge 2 ] || die "--coverage takes deeper-as-today or exhaustive"; COVERAGE=$2; shift ;;
    --shard) [ $# -ge 2 ] || die "--shard takes I/N"; SHARD=$2; shift ;;
    --builds) [ $# -ge 2 ] || die "--builds takes all, pull-request or after-merge"; BUILDS=$2; shift ;;
    --allow-unchecked) ALLOW=1 ;;
    --no-build) BUILD=0 ;;
    --log) export BLAST_LOG=1 ;;
    --dump) [ $# -ge 2 ] || die "--dump takes a folder"; mkdir -p "$2" || die "could not make $2"; BLAST_DUMP=$(cd "$2" && pwd -P); export BLAST_DUMP; shift ;;
    --repeat-check) export BLAST_LOG=1 BLAST_REPEAT_CHECK=1 ;;
    --json|--md) ARGS+=("$1" "$2"); shift ;;
    --map) [ $# -ge 2 ] || die "--map takes a file"; MAP=$2; shift ;;
    --dir) [ $# -ge 2 ] || die "--dir takes a folder"; RDIR=$2; shift ;;
    --summary) [ $# -ge 2 ] || die "--summary takes a file"; SUMMARY=$2; shift ;;
    -*) die "unknown option $1" ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done
case "$N" in ''|*[!0-9]*) die "-n takes a number" ;; esac
case "$BUILDS" in '') BUILDS=all ;; all|pull-request|after-merge) ;; *) die "--builds takes all, pull-request or after-merge, not $BUILDS" ;; esac
# a part of the jobs is dealt out as one shard when no shard is asked for
[ "$BUILDS" = all ] || SHARD=${SHARD:-1/1}
if [ "$STAGES" = improve ]; then
  # resumeStaged's fresh Improve: today's deeper run under the stage's name, at the deeper-as-today coverage only
  [ -z "$COVERAGE" ] || die "--stages improve takes no --coverage: it runs deeper-as-today"
  COVERAGE=deeper-as-today
fi
if [ -n "$STAGES" ]; then
  case "$STAGES" in full|improve) ;; *) die "--stages takes full or improve" ;; esac
  case "${COVERAGE:=deeper-as-today}" in deeper-as-today|exhaustive) ;; *) die "--coverage takes deeper-as-today or exhaustive" ;; esac
  [ -z "${BLAST_OVERRIDES:-}" ] || die "--stages runs its own coverage; unset BLAST_OVERRIDES"
  # keyed by key.py with the policy version, so that a staged run never resumes the folder of a default one
  export CLOCK_STAGES=$STAGES CLOCK_COVERAGE=$COVERAGE CLOCK_STAGED_POLICY=fio-1
elif [ -n "$COVERAGE" ]; then die "--coverage needs --stages full"; fi

case "$cmd" in compare|same) set -- "${ARGS[@]:0:2}" ;; record) set -- "${ARGS[@]:1:1}" ;; esac; for jobs in "$@"; do [ -d "$jobs" ] || die "$jobs is not a folder"; done
case "$cmd" in
  run)
    worktree "${ARGS[0]:-}"; out=${ARGS[1]:-}; [ -n "$out" ] || die "run <worktree> <out>"
    mkdir -p "$out"; out=$(cd "$out" && pwd -P)
    if [ "${BLAST_LOG:-}" = 1 ] && [ ! -d "$out/maker-log" ] && ls "$out"/[!_]*.json > /dev/null 2>&1; then die "--log: $out holds jobs made without a log; use a new folder"; fi
    if [ -n "$SHARD" ]; then
      [ -z "${BLAST_ONLY:-}" ] || die "--shard, --builds and BLAST_ONLY each choose the jobs"
    fi
    generate "$out" "$N" "$BUILD" || die "the run is incomplete; rerun the same command to resume"
    ;;
  compare) [ ${#ARGS[@]} -ge 2 ] || die "compare [--map renames.txt] <before> <after> [--json out.json]"
    python3 "$HERE/compare.py" ${MAP:+--map "$MAP"} "${ARGS[@]}" ;;
  same) [ ${#ARGS[@]} -ge 2 ] || die "same <a> <b>"
    python3 "$HERE/cache.py" same "${ARGS[@]}" ;;
  record) sub=${ARGS[0]:-}; case "$sub" in write|check) ;; *) die "record write|check <jobs> (see the header)" ;; esac
    [ ${#ARGS[@]} -eq 2 ] || die "record $sub <jobs folder>"
    python3 "$HERE/record.py" "$sub" ${MAP:+--map "$MAP"} ${RDIR:+--dir "$RDIR"} ${SUMMARY:+--summary "$SUMMARY"} ${ALLOW:+--allow-unchecked} --builds "$BUILDS" "$jobs" ;;
esac
