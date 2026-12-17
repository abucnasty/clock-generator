#!/bin/bash
# preflight-scan.sh <worktree> <out> <obligations|published|conservation|inflight|terminal_coverage> [-n N]
#
# Runs preflight.scan.ts on the blast's jobs of all eight groups in <worktree> (any checkout, this branch's or another's),
# with N processes (default 4), each a shard of the job list. Installs the scan, the blast's job list and its dist vitest
# config into <worktree>/clock-generator/tests/game/builds/.scratch/ (gitignored), as blast.sh does, and runs the engine from
# the worktree's dist/ (build it first). Writes <out>/<job>.json and <out>/.logs/. compare.py reads the folders.
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
BLAST=$(cd "$HERE/../blast" && pwd -P)
die() { echo "preflight-scan.sh: $*" >&2; exit 1; }
[ $# -ge 3 ] || die "usage: preflight-scan.sh <worktree> <out> <obligations|published|conservation|inflight|terminal_coverage> [-n N]"
W=$(cd "$1" && pwd -P) || die "no folder $1"; OUT=$2; MODE=$3; shift 3
N=4
while [ $# -gt 0 ]; do case "$1" in -n) N=$2; shift ;; *) die "unknown option $1" ;; esac; shift; done
case "$MODE" in obligations|published|conservation|inflight|terminal_coverage) ;; *) die "mode is obligations, published, conservation, inflight or terminal_coverage" ;; esac
E="$W/clock-generator"; SCRATCH=tests/game/builds/.scratch
[ -x "$E/node_modules/.bin/vitest" ] || die "no node_modules in $E"
git -C "$W" check-ignore -q "$E/$SCRATCH/x.ts" || die "$E/$SCRATCH is not gitignored; refusing to write there"
mkdir -p "$E/$SCRATCH" "$OUT/.logs" || die "could not make the folders"
OUT=$(cd "$OUT" && pwd -P)
cp "$HERE/preflight.scan.ts" "$E/$SCRATCH/preflight.scan.ts" && cp "$BLAST/blast.blastrun.ts" "$E/$SCRATCH/blast.blastrun.ts" \
  && cp "$BLAST/blast.digest.ts" "$E/$SCRATCH/blast.digest.ts" && cp "$BLAST/vitest.dist.config.ts" "$E/$SCRATCH/vitest.scratch-dist.config.ts" \
  || die "could not install the scan into $E/$SCRATCH"
git -C "$W" rev-parse HEAD > "$OUT/.logs/head" 2>/dev/null
cd "$E" || die "no $E"
seq 1 "$N" | xargs -P "$N" -I{} sh -c "env -u CLOCK_PROOF_PHASES NO_COLOR=1 SCRATCH_SILENT=0 SCRATCH_INCLUDE=$SCRATCH/preflight.scan.ts \
  BLAST_GROUPS=config,pickup,overhood,front,blocked,containers,variants,fluid PREFLIGHT_OUT='$OUT' PREFLIGHT_MODE=$MODE PREFLIGHT_SHARD={}/$N \
  ./node_modules/.bin/vitest run --config $SCRATCH/vitest.scratch-dist.config.ts > '$OUT/.logs/shard-{}.log' 2>&1"
status=$?
echo "preflight-scan.sh: $(ls "$OUT" | grep -c '\.json$') files in $OUT (exit $status)"
exit $status
