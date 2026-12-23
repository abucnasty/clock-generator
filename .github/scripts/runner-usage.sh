#!/usr/bin/env bash
# runner-usage.sh start|report
#
# What a job of test.yml takes of its runner. `start` prints the processor and the memory (hosted runners differ in both) and
# leaves a process that notes the memory in use once a second. `report`, the last step of the job, prints the highest value
# and the processor time since the start, also when the job failed. Memory in use is that of the whole runner: what no
# process can still get, and the swap in use. The files are in RUNNER_TEMP. Linux only.
set -euo pipefail

FILES=${RUNNER_TEMP:?}/runner-usage
memory() { awk '{ kb[$1] = $2 } END { print kb["MemTotal:"] - kb["MemAvailable:"] + kb["SwapTotal:"] - kb["SwapFree:"] }' /proc/meminfo; }
# seconds in which a processor was busy: all states but idle and iowait. The guest times are part of user and nice
busy() { awk -v hertz="$(getconf CLK_TCK)" '/^cpu / { print ($2 + $3 + $4 + $7 + $8 + $9) / hertz }' /proc/stat; }

case ${1:-} in
  start)
    mkdir -p "$FILES"
    lscpu | grep -E '^(Model name|CPU\(s\)):'
    awk '/^(MemTotal|SwapTotal):/ { printf "%s %.1f GiB\n", $1, $2 / 1048576 }' /proc/meminfo
    busy > "$FILES/busy"
    date +%s > "$FILES/started"
    memory > "$FILES/peak"
    nohup "$0" sample > /dev/null 2>&1 &
    ;;
  sample)
    peak=0
    # until `report` or the end of the job, when the runner stops what is left
    while [ ! -e "$FILES/done" ]; do
      now=$(memory)
      if [ "$now" -gt "$peak" ]; then peak=$now; echo "$peak" > "$FILES/peak.new"; mv "$FILES/peak.new" "$FILES/peak"; fi
      sleep 1
    done
    ;;
  report)
    touch "$FILES/done"
    awk -v peak="$(cat "$FILES/peak")" -v before="$(cat "$FILES/busy")" -v after="$(busy)" -v seconds="$(($(date +%s) - $(cat "$FILES/started")))" \
      'BEGIN { printf "Peak memory in use: %.1f GiB\nProcessor time: %.0f s in %d s\n", peak / 1048576, after - before, seconds }'
    ;;
  *)
    echo "usage: runner-usage.sh start|report" >&2
    exit 2
    ;;
esac
