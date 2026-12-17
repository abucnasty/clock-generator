#!/bin/bash
# blast.sh: the blast radius of an engine change (sample configs and modelled fluid fixtures by default; BLAST_GROUPS also selects
# pickup, over-hood, front, blocked-output, container and variant fixtures; every
# alternative's exported clock hashed), from any worktree, with a cache keyed by the engine's content.
#
#   blast.sh key <worktree>                 the cache key of the worktree as it is (engine from git, job list from a
#                                           config-only pass, ~10 s) and whether it is cached
#   blast.sh before <worktree> [-n N] [--full] [--base K]
#                                           the "before" jobs: the cached entry when the key matches (no generation);
#                                           else generates them with N processes and stores them, rerunning only the
#                                           jobs the change reaches (below). Refuses a worktree with uncommitted
#                                           changes to the engine's paths
#   blast.sh run <worktree> <out> [-n N] [--no-store] [--no-build] [--full] [--base K]
#                                           generates into <out> (resumable: done jobs stay, stale claims are freed);
#                                           a complete run of a clean worktree is also stored in the cache
#   blast.sh run <worktree> <out> --log [-n N] [--no-store] [--no-build]
#                                           also writes the maker log: <out>/maker-log/<job>.jsonl, one JSON line an event, one file a job: what each
#                                           maker made, the clocks it listed with their windows, and why clocks were dropped (MAKER-LOG.md has the
#                                           schema). Off by default; the job file reports the generation's loop work in both modes, and the record is unchanged. The
#                                           switch is BLAST_LOG=1, which the option sets. It turns selection off (--full): a job carried from the
#                                           cache was not generated, so it has no log; a folder that holds jobs made without a log is refused
#   blast.sh run <worktree> <out> --repeat-check [-n N] [--no-store] [--no-build]
#                                           the maker log (--log) with the repeat check of each listed clock that holds on one copy: the clock is run
#                                           again on its windows narrowed to the ticks its run needed (event repeat_check, MAKER-LOG.md). The switch is
#                                           BLAST_REPEAT_CHECK=1, which the option sets with BLAST_LOG=1. It runs clocks the generation does not run, so
#                                           a job takes longer; it changes no job file and no record file, and the key does not hold it
#   blast.sh run <worktree> <out> --stages full|improve [--coverage deeper-as-today|exhaustive] [-n N] [--no-store] [--log] [--no-build]
#                                           the staged generation (generateStaged, src/crafting/staged.ts) with every per-job option, in place of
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
#                                           job file, so the key does not hold it; it turns selection off (--full), as a carried job has no result to write
#   blast.sh run <worktree> <out> --explore [-n N] [--no-store] [--no-build]
#                                           the explore mode (CLOCK_EXPLORE=1, which works on every command that generates): the engine is asked for the explored
#                                           strategies as well (`explore_strategies`), and each job file also holds `explored`: the selected clock and the best
#                                           explored one with the strategy, verdict and wake-ups a minute of each, and whether the explored one beats the selected
#                                           one. The selection is the shipped strategies' either way. The key holds the setting, so the run has a cache entry of its
#                                           own and carries nothing from a normal one (a first run generates every job)
#   blast.sh explore <jobs>                 the jobs of an explore run (a folder or a cache entry) listed by explore.py: per job the shipped pick, the best explored
#                                           clock (strategy, wakeups a minute, verdict) and which wins; exits 1 on a folder that was not made with --explore
#   blast.sh run <worktree> <out> --shard I/N [-n N] [--no-store] [--no-build]
#                                           generates only shard I of N of the jobs (1-based; shard.py: the job list dealt out by each job's
#                                           measured CI seconds, ci/record-durations.json, so that the shards finish together), the way CI
#                                           runs the record check on N runners; never cached. <out> then holds the shard's job files, its
#                                           _jobs.json and _shard.json; `shard.py merge <whole> <out of shard 1> ...` joins the N shards
#                                           into the folder `record check` reads. `shard.py plan` prints the split
#   blast.sh select <worktree> [--base K] [--no-build]
#                                           builds, then says which jobs a run would rerun and why; generates nothing
#   blast.sh store <worktree> <jobs-dir> --note <text> [--made-under NAME=VALUE ... | none]
#                                           stores finished jobs (made elsewhere, on the same engine and job list) as
#                                           the worktree's entry; jobs not in its list are left out and named. Refuses when
#                                           the folder's recorded environment (.env.json, written by run) is not the
#                                           current one, or when it has none: --made-under says what a folder from before
#                                           the record was made under, and must still equal the current environment
#   blast.sh compare [--map f] <before> <after> [--json f]   compare.py (folders or cache entries, the latter by key as `list` prints it; --map: a rename map, `old-key new-key` a line, applied to before's jobs, with the renamed jobs' config hashes compared): the clocks, and the results digest
#                                           (every job file's results_sha256: what the clock hash leaves out) per job and component;
#                                           exits 1, naming the side, when either side has no jobs
#   blast.sh same <a> <b>                   whether two jobs folders (or cache entries, by key) hold the same results, job by job (the
#                                           job's seconds, the property module's `properties` and the seconds of its checks are
#                                           timing, not results); exits 1, naming the side, when either side has no jobs
#   blast.sh slowed <before> <after> [-n N]  the jobs both sides have, most added seconds first (job seconds are stored in every job
#                                           file): old, new, added seconds and ratio of the top N (default 10), then each
#                                           side's summed seconds over the shared jobs. Text only, nothing written; sides as
#                                           in `compare` (a folder or a cache key), exits 1, naming the side, when a side has
#                                           no jobs. Blast seconds are noisy: they pick the jobs to time one at a time on a
#                                           quiet machine, they are not a speed result
#   blast.sh record write <jobs> [--dir D]  writes the record (clock-generator/record/, one small JSON per job: the selected clock and every
#                                           alternative, record.py) from a jobs folder or a cache entry (by key) of a run of all eight groups
#                                           (BLAST_GROUPS=config,pickup,overhood,front,blocked,containers,variants,fluid)
#   blast.sh record check [--map f] [--dir D] [--summary f] [--allow-unchecked] <jobs>
#                                           regenerates the records from <jobs> and compares them with the committed ones field by field:
#                                           a table of job, field, before, after; exits 1 on any difference (--map: a rename map as in
#                                           `compare`, applied to the committed records); then the properties of the run (the job files'
#                                           `properties`, tests/game/builds/record-properties.ts: seven properties on every alternative of every job,
#                                           judged where the results are made): a table of job, property, alternative and the values, exit 1 on any
#                                           problem, and on a job with none of them (a run from before the module, or carried from one: --full
#                                           reruns it; --allow-unchecked lists such jobs and goes on); then the per-job checks (the job files'
#                                           `checks`, tests/game/builds/record-job-checks.ts: what a test of the build used to check on the result and
#                                           the record does not hold): a table of job, check and the expected and actual values, exit 1 on any failure, judged and carried like the properties
#   blast.sh list                           the cache's entries
#
# The worktree may be another checkout than this script's: blast.blastrun.ts, blast.digest.ts, blast.recorder.ts and the two vitest configs beside this
# script are copied into its tests/game/builds/.scratch/ (gitignored) and run there, so a worktree from before these
# scripts can be measured too. The key's engine half is key.py's; its jobs half the job list's hash.
#
# Rerunning only what a change reaches (#378). Every job generates in a process of its own (so that none meets what an
# earlier job left in the engine's memory: a memo, say) and blast.recorder.ts / blast.blastrun.ts record which functions of
# the engine's build (dist/) ran in it (V8 coverage, from before the engine loads) and which files loaded: the job's
# footprint, stored in the cache entry beside its result (functions/, see functions.js). When the key misses, the nearest
# cached entry (in git) with footprints becomes the base, and a job is rerun only if
#   - it is new, or its config changed (the job list's per-job config hash), or the base has no footprint for it; or
#   - a function it ran is gone or differs ("differs" is the built code, a function's own tokens without comments or
#     layout, the code of functions nested in it left out; what ran while the engine loaded counts for every job); or
#   - a function it ran reads a name whose value changed: a top-level declaration (`const LIMIT = 4`, an import, a class's
#     statics) with other code, or one that reads such a name (read by name, in any file: a name that is only in the new
#     build is not a change, code that did not change cannot read it); or
#   - it loaded a file where a statement that only runs (a call, a patch of a prototype) is not the same; or
#   - a class that extends another gained or lost a member, or changed what it extends: then every job reruns (an implicit
#     constructor leaves no trace of the class in a footprint, and the new member may override an inherited one); or
#   - the engine's game data (resources/ but the sample configs and notes), package-lock.json (which has the version the
#     blueprints carry) or tsconfig.json differ from the base's: then no entry is a base and every job generates.
# Every other job's result is copied from the base, with its footprint. The engine is deterministic, so a job that ran no
# changed code cannot change: a change of comments or layout only reruns nothing, and the run's result is what a full run
# gives (checked job by job on real changes of the engine, see #378). What it cannot see: a value read by something other
# than its name (a computed property, a namespace passed around), and a global patched at run time. A change that reaches
# the main path (generateClockForConfig, the grouped hands) reruns nearly every job: the footprints say which jobs run a
# function, not which jobs a change of it alters. BLAST_SETUP and BLAST_ONLY runs, and runs of a worktree with uncommitted
# changes outside src/, are never selective. --full turns selection off; --base K
# names the cache entry to carry from (blast.sh list); `select` says what a run would rerun and why; the functions
# are recorded only with BLAST_FUNCTIONS=1 (by default nothing is, and the entry then cannot be a base: set it for the run that
# stores a base meant for later selective runs, e.g. after an engine merge); recording makes a full generation about 1.5
# times as long in CPU time.
#
# The key also holds the environment variables that change what a blast generates (key.py ENV_KEYED: CLOCK_EXPLORE), by
# name and value, "unset" apart from any value: a run under such a setting has a key of its own, is stored and reused like any
# other, and never carries jobs from an entry made under another setting. With none set the key is what it always was. Every
# command that runs or stores refuses, naming the variable, when the environment holds a CLOCK_* or CORE_* variable that key.py
# has on no list.
#
# Env: BLAST_DURATIONS (the durations --shard deals out by, default ci/record-durations.json), BLAST_GROUPS, BLAST_SKIP (jobs to leave out; none by default), BLAST_ONLY (run only these jobs, by ConfigPaths name; never cached; the run is complete, and exits 0, when every listed job is done), BLAST_SETUP (comma list of setup files from
# clock-generator/, e.g. a rule patch; such a run is never cached), BLAST_CACHE (default
# <main checkout>/clock-generator/.scratch/blast-cache, shared by every worktree of the repository), BLAST_LOCK (a file
# that lets the blasts which name it generate one at a time; by default a blast locks <out>/.generate.lock, its own output
# folder, so two blasts started side by side both run: the guard admits a job by its memory, and two blasts of -n 4 peaked at
# 4.55 and 4.20 GiB side by side. Before, one lock of the cache made every second blast on the host wait, because memory ran out
# with two at once on 2026-10-23).
# Temporary files (the key's work folder, the folder of `select`) are made under the cache, never in /tmp or TMPDIR.
# A run takes <out>/.lock (cache.py lock: made by the mkdir system call, so one of two blasts of one folder generates and the
# other stops, naming it; the lock of a blast that is gone is taken over).
# The N processes start together and take the jobs slowest first, each by claiming it (<out>/.claims/<job>, a folder only one
# process can make) and writing a line to <out>/.logs/claims.log. After the run, `cache.py claims` stops the command unless every
# listed job has one claim and one job file and no job was claimed twice. The order: the seconds each job took in the last
# complete run here (<cache>/durations/core.json, written after every
# complete run but a subset (BLAST_ONLY, --shard), one under BLAST_SETUP or BLAST_OVERRIDES, and one slowed by --log,
# --repeat-check, --explore or BLAST_FUNCTIONS=1); without that file, ci/record-durations.json.
# Delete the file to go back to the CI order. The order never changes a job file or the job list.
# Needs the worktree's own node_modules (scripts/worktree/setup.sh). N defaults to 4: each process is one vitest run
# and one fork worker on one core, and the 53 jobs of the default groups peak at about 2.8 GiB with 4 (0.24.0), inside the
# 4.5 GiB at which a 5 GiB guard cap throttles; keep the machine's total in mind when other sessions run.
#
# Build the native simulator with npm run build:core-addon before a run. The cache key includes the Rust
# sources and the add-on loaded by Node (key.py).
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
# the main checkout: the parent of the repository's common git folder, the same from every worktree
MAIN=$(cd "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)
CACHE=${BLAST_CACHE:-$MAIN/clock-generator/.scratch/blast-cache}
SCRATCH=tests/game/builds/.scratch
TEST=$SCRATCH/blast.blastrun.ts
die() { echo "blast.sh: $*" >&2; exit 1; }
# a compare/same argument: a folder as given, else the name of a cache entry (a key as `list` prints it) resolved to that entry
entry_arg() {
  if [ -d "$1" ]; then printf '%s\n' "$1"
  elif [ -f "$CACHE/$1/MANIFEST.json" ]; then printf '%s\n' "$CACHE/$1"
  else die "$1 is neither a folder nor a cache entry of $CACHE"; fi
}
say() { echo "== $*"; }

worktree() {
  [ -n "${1:-}" ] && [ -d "$1/clock-generator" ] || die "not a worktree with clock-generator/: ${1:-<none>}"
  W=$(cd "$1" && pwd -P); E="$W/clock-generator"
  [ -x "$E/node_modules/.bin/vitest" ] || die "no node_modules in $E: run scripts/worktree/setup.sh $W"
  [ -L "$E/node_modules" ] && echo "blast.sh: warning: $E/node_modules is a symlink ($(readlink "$E/node_modules")); give the worktree its own (setup.sh --unlink)" >&2
  git -C "$W" check-ignore -q "$E/$SCRATCH/x.ts" || die "$E/$SCRATCH is not gitignored in this worktree; refusing to write there"
  mkdir -p "$E/$SCRATCH"
  cp "$HERE/blast.blastrun.ts" "$E/$TEST" && cp "$HERE/blast.recorder.ts" "$E/$SCRATCH/blast.recorder.ts" \
    && cp "$HERE/blast.digest.ts" "$E/$SCRATCH/blast.digest.ts" \
    && cp "$HERE/vitest.src.config.ts" "$E/$SCRATCH/vitest.scratch-src.config.ts" \
    && cp "$HERE/vitest.dist.config.ts" "$E/$SCRATCH/vitest.scratch-dist.config.ts" || die "could not copy the blast test into $E/$SCRATCH"
}

# the key of the worktree as it is: sets KEY, KEYDIR (holds engine.json and _jobs.json), DIRTY
compute_key() {
  mkdir -p "$CACHE" || die "could not make $CACHE"
  KEYDIR=$(mktemp -d "$CACHE/.blast-key.XXXXXX") || die "could not make a folder under $CACHE"
  trap 'rm -rf "$KEYDIR"' EXIT
  python3 "$HERE/key.py" "$W" > "$KEYDIR/engine.json" || die "key.py failed"
  DIRTY=$(python3 -c "import json,sys; print('\n'.join(json.load(open(sys.argv[1]))['dirty']))" "$KEYDIR/engine.json")
  (cd "$E" && env -u CLOCK_PROOF_PHASES -u BLAST_ONLY NO_COLOR=1 SCRATCH_INCLUDE=$TEST BLAST_MODE=jobs BLAST_OUT="$KEYDIR" \
    ./node_modules/.bin/vitest run --config $SCRATCH/vitest.scratch-src.config.ts > "$KEYDIR/jobs-pass.log" 2>&1) \
    || die "the job-list pass failed ($KEYDIR/jobs-pass.log)"
  [ -f "$KEYDIR/_jobs.json" ] || die "the job-list pass wrote no _jobs.json ($KEYDIR/jobs-pass.log)"
  KEY=$(python3 -c "import json,sys; e=json.load(open(sys.argv[1])); j=json.load(open(sys.argv[2])); print(e['engine'][:12]+'-'+j['jobs_sha256'][:12])" "$KEYDIR/engine.json" "$KEYDIR/_jobs.json")
}

describe_key() {
  python3 - "$KEYDIR/engine.json" "$KEYDIR/_jobs.json" <<'EOF'
import json, sys
e, j = json.load(open(sys.argv[1])), json.load(open(sys.argv[2]))
print(f"   engine {e['engine'][:12]} ({e['format']}: src {e['src'][:12]} over {e['src_files']} files without *.test.ts and *.md,"
      f" resources {e['resources'][:12]}, package-lock {e['lock'][:12]}, tsconfig {e['tsconfig'][:12]}; HEAD {e['rev'][:8]})")
if e.get('env'):
    print("   env    " + ' '.join(f"{n}={v!r}" for n, v in e['env'].items()))
if e.get('core'):
    c = e['core']
    print(f"   core   {c['tree'][:12]} over {c['tree_files']} files without *.md,"
          f" add-on {(c['addon_sha256'] or 'missing')[:12]}")
print(f"   jobs   {j['jobs_sha256'][:12]} ({j['format']}: {j['count']} jobs, groups {','.join(j['groups'])}, skip {','.join(j['skip']) or 'none'})")
EOF
}

# Selection: copies into $1 the results of every job the change does not reach, from the nearest cached entry that recorded
# footprints, and leaves $1/.seed.json (which entry, which jobs were carried, which rerun and why). Needs KEYDIR, the built dist/.
seed() {
  local out=$1 bases chosen fdir bjobs
  if [ "$FULL" = 1 ]; then say "selection off (--full): every job generates"; return 0; fi
  if [ -n "${BLAST_ONLY:-}" ] || [ -n "${BLAST_SETUP:-}" ]; then say "selection off (BLAST_ONLY or BLAST_SETUP): every job generates"; return 0; fi
  if [ -n "$(echo "$DIRTY" | grep -v ' clock-generator/src/')" ]; then say "selection off (uncommitted changes outside src/): every job generates"; return 0; fi
  bases=$(python3 "$HERE/cache.py" bases "$CACHE" "$KEYDIR/engine.json" "$KEYDIR/_jobs.json" "$(node "$HERE/functions.js" tool)" "$W")
  if [ -n "$BASE" ]; then chosen=$(echo "$bases" | grep "\"key\": \"$BASE\"" | head -1)
  else chosen=$(echo "$bases" | head -1); fi
  if [ -z "$chosen" ]; then say "no cached entry with footprints to carry jobs from${BASE:+ ($BASE is not one)}: every job generates"; return 0; fi
  fdir=$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['functions'])" "$chosen")
  bjobs=$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['jobs'])" "$chosen")
  say "carrying from $(python3 -c "import json,sys; c=json.loads(sys.argv[1]); print(c['key'], '(commit', c['rev'][:8] + ',', c['distance'], 'commits away)')" "$chosen")"
  node "$HERE/functions.js" plan --dist "$E/dist" --base "$fdir" --jobs "$KEYDIR/_jobs.json" --base-jobs "$bjobs/_jobs.json" --out "$out/.plan.json" \
    || { say "the plan failed: every job generates"; return 0; }
  python3 "$HERE/cache.py" seed "$out" "$bjobs" "$fdir" "$KEYDIR/_jobs.json" ${DRY:+--dry}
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
  # the keyed environment the folder's jobs are made under, for `store` to check (a resume under another refused above)
  python3 -c "import json,sys; print(json.dumps(json.load(open(sys.argv[1]))['env'], sort_keys=True))" "$KEYDIR/engine.json" > "$out/.env.json"
  # a claim without its job file was left by a process that stopped: free it
  for c in "$out"/.claims/*; do [ -d "$c" ] && [ ! -f "$out/$(basename "$c").json" ] && rmdir "$c"; done
  # and a job file it was writing when it stopped (`cache.py claims` refuses one left after a run)
  rm -f "$out"/.*.json.*.tmp
  if [ "$build" = 1 ]; then say "npm run build ($E)"; (cd "$E" && npm run --silent build) || { rm -rf "$out/.lock"; die "npm run build failed"; }; fi
  [ -f "$out/.seed.json" ] || seed "$out" || { rm -rf "$out/.lock"; exit 1; }
  # the job list as the built engine makes it, for the processes below and for the check that dist/ is not stale. It is the
  # list of BLAST_ONLY (and BLAST_GROUPS, BLAST_SKIP) when one is set: a deliberate subset is complete when its jobs are done.
  # A list made under another BLAST_ONLY is made again
  if [ -f "$out/_jobs.json" ] && [ "$(python3 -c "import json,sys; print(','.join(json.load(open(sys.argv[1])).get('only') or []))" "$out/_jobs.json")" != "${BLAST_ONLY:-}" ]; then
    rm -f "$out/_jobs.json"
  fi
  if [ ! -f "$out/_jobs.json" ]; then
    (cd "$E" && env -u CLOCK_PROOF_PHASES BLAST_FUNCTIONS=0 NO_COLOR=1 SCRATCH_INCLUDE=$TEST SCRATCH_SETUP="${BLAST_SETUP:-}" BLAST_MODE=jobs BLAST_OUT="$out" \
      ./node_modules/.bin/vitest run --config $SCRATCH/vitest.scratch-dist.config.ts > "$out/.logs/jobs-pass.log" 2>&1) \
      && [ -f "$out/_jobs.json" ] || { rm -rf "$out/.lock"; die "the job-list pass of the built engine failed ($out/.logs/jobs-pass.log)"; }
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
    # each of the n slots runs one process per job (BLAST_ONE), until none is left; three failures in a row end the slot
    (fails=0
     while [ ! -e "$out/.drained" ] && [ "$fails" -lt 3 ]; do
       if (cd "$E" && env -u CLOCK_PROOF_PHASES NO_COLOR=1 SCRATCH_INCLUDE=$TEST SCRATCH_SETUP="${BLAST_SETUP:-}" BLAST_MODE=generate BLAST_ONE=1 \
             BLAST_OUT="$out" BLAST_CLAIMS="$out/.claims" BLAST_LEDGER="$out/.logs/claims.log" BLAST_ORDER="$ordered" \
             ./node_modules/.bin/vitest run --config $SCRATCH/vitest.scratch-dist.config.ts) >> "$out/.logs/proc$i.log" 2>&1
       then fails=0; else fails=$((fails + 1)); fi
     done
     [ "$fails" -lt 3 ]) &
    PIDS+=($!)
  done
  local failed=0
  for p in ${PIDS[@]+"${PIDS[@]}"}; do wait "$p" || failed=$((failed + 1)); done
  set +m; trap - INT TERM
  rm -rf "$out/.lock"
  [ "$failed" = 0 ] || echo "blast.sh: $failed of $n processes failed (see $out/.logs/)" >&2
  if [ -z "${BLAST_ONLY:-}" ] && [ -z "${BLAST_SETUP:-}" ] && { [ "${BLAST_FUNCTIONS:-}" = 1 ] || [ -f "$out/.seed.json" ]; }; then
    node "$HERE/functions.js" collect --dist "$E/dist" --raw "$out/.functions" --out "$out/functions" --carry "$out/.seed.json" \
      || echo "blast.sh: could not write the footprints; the entry will not be a base" >&2
  fi
  local claimed=0
  python3 "$HERE/cache.py" claims "$out" || claimed=1
  python3 "$HERE/cache.py" complete "$out" && [ "$claimed" = 0 ] || return 1
  # the seconds of this run for the next one's order: a whole run of every job as a blast makes it, not a subset, a shard, nor one
  # slowed by recording functions, the maker log or the explore mode
  if [ -n "$order" ] && [ -z "${BLAST_ONLY:-}" ] && [ -z "${BLAST_SETUP:-}" ] && [ -z "${BLAST_OVERRIDES:-}" ] && [ "${BLAST_FUNCTIONS:-}" != 1 ] \
    && [ "${BLAST_LOG:-}" != 1 ] && [ "${CLOCK_EXPLORE:-}" != 1 ] && [ -z "${BLAST_DUMP:-}" ] && [ -z "${CLOCK_STAGES:-}" ]; then
    python3 "$HERE/cache.py" seconds "$out" "$order" || echo "blast.sh: could not write the seconds of this run to $order" >&2
  fi
  return 0
}

# a JSON object from key value pairs (no braces for the shell to expand)
json_of() { python3 -c 'import json, sys; a = sys.argv[1:]; print(json.dumps(dict(zip(a[0::2], a[1::2]))))' "$@"; }

store_entry() { # $1 jobs dir, $2 source json
  python3 "$HERE/cache.py" store "$CACHE" "$KEY" "$1" "$KEYDIR/_jobs.json" "$KEYDIR/engine.json" "$2"
}

cmd=${1:-}; shift || true
# the staged generation's switches come from --stages and --coverage only, never from the caller's environment
for v in CLOCK_STAGES CLOCK_COVERAGE CLOCK_STAGED_POLICY; do
  [ -z "${!v+x}" ] || echo "blast.sh: $v was set in the environment and is ignored; use --stages and --coverage" >&2
  unset "$v"
done
STAGES=""; COVERAGE=""
DRY=""; ALLOW=""; SHARD=""; N=4; NSLOW=10; STORE=1; BUILD=1; NOTE=""; FULL=0; BASE=""; MAP=""; RDIR=""; SUMMARY=""; ARGS=(); MADE=()
while [ $# -gt 0 ]; do
  case "$1" in
    -n) N=$2; NSLOW=$2; shift ;;
    --no-store) STORE=0 ;;
    --explore) export CLOCK_EXPLORE=1 ;;
    --stages) [ $# -ge 2 ] || die "--stages takes full or improve"; STAGES=$2; shift ;;
    --coverage) [ $# -ge 2 ] || die "--coverage takes deeper-as-today or exhaustive"; COVERAGE=$2; shift ;;
    --shard) [ $# -ge 2 ] || die "--shard takes I/N"; SHARD=$2; shift ;;
    --allow-unchecked) ALLOW=1 ;;
    --no-build) BUILD=0 ;;
    --note) NOTE=$2; shift ;;
    --full) FULL=1 ;;
    --log) export BLAST_LOG=1; FULL=1 ;;
    --dump) [ $# -ge 2 ] || die "--dump takes a folder"; mkdir -p "$2" || die "could not make $2"; BLAST_DUMP=$(cd "$2" && pwd -P); export BLAST_DUMP; FULL=1; shift ;;
    --repeat-check) export BLAST_LOG=1 BLAST_REPEAT_CHECK=1; FULL=1 ;;
    --base) BASE=$2; shift ;;
    --made-under) MADE+=("$2"); shift ;;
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
if [ "$STAGES" = improve ]; then
  # resumeStaged's fresh Improve: today's deeper run under the stage's name, at the deeper-as-today coverage only
  [ -z "$COVERAGE" ] || die "--stages improve takes no --coverage: it runs deeper-as-today"
  COVERAGE=deeper-as-today
fi
if [ -n "$STAGES" ]; then
  case "$STAGES" in full|improve) ;; *) die "--stages takes full or improve" ;; esac
  case "${COVERAGE:=deeper-as-today}" in deeper-as-today|exhaustive) ;; *) die "--coverage takes deeper-as-today or exhaustive" ;; esac
  [ -z "${BLAST_OVERRIDES:-}" ] || die "--stages runs its own coverage; unset BLAST_OVERRIDES"
  # keyed by key.py with the policy version, so that a staged run never shares a cache entry with a default one
  export CLOCK_STAGES=$STAGES CLOCK_COVERAGE=$COVERAGE CLOCK_STAGED_POLICY=fio-1
elif [ -n "$COVERAGE" ]; then die "--coverage needs --stages full"; fi

case "$cmd" in
  key)
    worktree "${ARGS[0]:-}"; compute_key
    say "key $KEY"; describe_key
    [ -n "$DIRTY" ] && { echo "   DIRTY (the engine part is HEAD's, not the working tree's):"; echo "$DIRTY" | sed 's/^/     /'; }
    if entry=$(python3 "$HERE/cache.py" lookup "$CACHE" "$KEY" 2>/dev/null); then echo "   cached: $entry"; else echo "   not cached"; fi
    ;;
  before)
    [ -z "${BLAST_ONLY:-}" ] || die "before takes every job; unset BLAST_ONLY"
    [ -z "${BLAST_SETUP:-}" ] || die "before is the engine as it is; unset BLAST_SETUP"
    worktree "${ARGS[0]:-}"; compute_key
    [ -z "$DIRTY" ] || { echo "$DIRTY" >&2; die "the worktree has uncommitted changes to the engine's paths (above); \"before\" is a committed engine"; }
    say "key $KEY"; describe_key
    if entry=$(python3 "$HERE/cache.py" lookup "$CACHE" "$KEY"); then
      say "HIT: $entry (nothing generated)"; exit 0
    fi
    say "MISS: generating the before jobs"
    staging="$CACHE/.run-$KEY"
    generate "$staging" "$N" "$BUILD" || die "the run is incomplete; rerun the same command to resume ($staging)"
    cmp -s <(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['jobs_sha256'])" "$staging/_jobs.json") \
           <(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['jobs_sha256'])" "$KEYDIR/_jobs.json") \
      || die "the run's job list (engine from dist/) differs from the key's (from src/): is dist/ stale? ($staging)"
    rev=$(git -C "$W" rev-parse HEAD)
    store_entry "$staging" "$(json_of kind generated worktree "$W" rev "$rev" processes "$N" note "blast.sh before $(python3 "$HERE/cache.py" seednote "$staging")")" || exit 1
    rm -rf "$staging"
    say "stored: $(python3 "$HERE/cache.py" lookup "$CACHE" "$KEY")"
    ;;
  run)
    worktree "${ARGS[0]:-}"; out=${ARGS[1]:-}; [ -n "$out" ] || die "run <worktree> <out>"
    mkdir -p "$out"; out=$(cd "$out" && pwd -P)
    if [ "${BLAST_LOG:-}" = 1 ] && [ ! -d "$out/maker-log" ] && ls "$out"/[!_]*.json > /dev/null 2>&1; then die "--log: $out holds jobs made without a log; use a new folder"; fi
    compute_key
    if [ -n "$SHARD" ]; then
      # this shard's jobs, by name, as BLAST_ONLY takes them; every shard computes the whole split from the same two files
      [ -z "${BLAST_ONLY:-}" ] || die "--shard and BLAST_ONLY both choose the jobs"
      BLAST_ONLY=$(python3 "$HERE/shard.py" select "$KEYDIR/_jobs.json" "${BLAST_DURATIONS:-$HERE/../../ci/record-durations.json}" "$SHARD" --write "$out/_shard.json") || exit 1
      export BLAST_ONLY
      say "shard $SHARD: $(echo "$BLAST_ONLY" | tr ',' '\n' | wc -l) jobs"
    fi
    generate "$out" "$N" "$BUILD" || die "the run is incomplete; rerun the same command to resume"
    if [ "$STORE" = 1 ] && [ -z "${BLAST_ONLY:-}" ] && [ -z "${BLAST_SETUP:-}" ]; then
      if [ -n "$DIRTY" ]; then say "not cached: uncommitted changes to the engine's paths"
      elif ! cmp -s <(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['jobs_sha256'])" "$out/_jobs.json") \
                    <(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['jobs_sha256'])" "$KEYDIR/_jobs.json"); then
        say "not cached: the run's job list differs from the worktree's now"
      else
        rev=$(git -C "$W" rev-parse HEAD)
        store_entry "$out" "$(json_of kind generated worktree "$W" rev "$rev" processes "$N" note "blast.sh run $(python3 "$HERE/cache.py" seednote "$out")")" || true
      fi
    fi
    ;;
  select)
    worktree "${ARGS[0]:-}"; compute_key; say "key $KEY"
    if [ "$BUILD" = 1 ]; then say "npm run build ($E)"; (cd "$E" && npm run --silent build) || die "npm run build failed"; fi
    out=$(mktemp -d "$CACHE/.blast-select.XXXXXX") || die "could not make a folder under $CACHE"; DRY=1; seed "$out"; rm -rf "$out"
    ;;
  store)
    worktree "${ARGS[0]:-}"; src=${ARGS[1]:-}; [ -d "$src" ] && [ -n "$NOTE" ] || die "store <worktree> <jobs-dir> --note <text>"
    src=$(cd "$src" && pwd -P)
    compute_key
    [ -z "$DIRTY" ] || die "the worktree has uncommitted changes to the engine's paths"
    python3 "$HERE/key.py" --check-store "$src" "$KEYDIR/engine.json" ${MADE[@]+"${MADE[@]}"} || die "not stored"
    say "key $KEY"; describe_key
    rev=$(git -C "$W" rev-parse HEAD)
    store_entry "$src" "$(json_of kind stored from "$src" worktree "$W" rev "$rev" note "$NOTE")"
    ;;
  compare) [ ${#ARGS[@]} -ge 2 ] || die "compare [--map renames.txt] <before> <after> [--json out.json]"
    ARGS[0]=$(entry_arg "${ARGS[0]}") && ARGS[1]=$(entry_arg "${ARGS[1]}") || exit 1
    python3 "$HERE/compare.py" ${MAP:+--map "$MAP"} "${ARGS[@]}" ;;
  same) [ ${#ARGS[@]} -ge 2 ] || die "same <a> <b>"
    ARGS[0]=$(entry_arg "${ARGS[0]}") && ARGS[1]=$(entry_arg "${ARGS[1]}") || exit 1
    python3 "$HERE/cache.py" same "${ARGS[@]}" ;;
  slowed) [ ${#ARGS[@]} -eq 2 ] || die "slowed <before> <after> [-n N]"
    ARGS[0]=$(entry_arg "${ARGS[0]}") && ARGS[1]=$(entry_arg "${ARGS[1]}") || exit 1
    python3 "$HERE/slowed.py" "${ARGS[@]}" -n "$NSLOW" ;;
  record) sub=${ARGS[0]:-}; case "$sub" in write|check) ;; *) die "record write|check <jobs> (see the header)" ;; esac
    [ ${#ARGS[@]} -eq 2 ] || die "record $sub <jobs folder or cache entry>"
    jobs=$(entry_arg "${ARGS[1]}") || exit 1
    python3 "$HERE/record.py" "$sub" ${MAP:+--map "$MAP"} ${RDIR:+--dir "$RDIR"} ${SUMMARY:+--summary "$SUMMARY"} ${ALLOW:+--allow-unchecked} "$jobs" ;;
  explore) [ ${#ARGS[@]} -eq 1 ] || die "explore <jobs folder or cache entry>"
    jobs=$(entry_arg "${ARGS[0]}") || exit 1
    python3 "$HERE/explore.py" "$jobs" ;;
  list) python3 "$HERE/cache.py" list "$CACHE" ;;
  *) sed -n '2,/^set -u/{/^#/p}' "$0"; exit 2 ;;
esac
