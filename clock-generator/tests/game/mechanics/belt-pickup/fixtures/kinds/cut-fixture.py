#!/usr/bin/env python3
"""cut-fixture.py <recordings folder> <output folder> [--check] [--set <name>]

Cuts the belt-pickup recordings of every inserter kind (README.md: how they are recorded) into the traces the core
replay reads (tests/core/replays/belt-pickup-kinds.test.ts). recorded-sets.json beside this script describes the sets.
<recordings folder> holds one folder per set (its "recordings"), each with one folder per game (oin-meta.json,
oin-belt-pickups.jsonl.zst). --set cuts one set, needs no other set's recordings and leaves the other sets' files alone.
Writes <output folder>/<set>/<game>.json.zst, one file per game, and prints the bytes of each set and their sum. Over
the cap (with --set, the files of the other sets in <output folder> count too) it stops with exit code 1 before it
writes anything. --check cuts and counts only. --self-test (alone) runs the
hand-made checks of the departure marker and the clipped hand.

A recording's sample t shows the game after its update t - 1; the inserter is let go at sample 0, so update 0 is its
first. A trace keeps samples 0 to `last`. Positions are in 1/256 tile from the end of the pickup piece's lane, counted
down to 0; the lines upstream of the pickup piece follow on.

A trace:
  id        <set>/<game>/<cell>
  key       kind, quality, hand, belt, stack (the belt stack size of the lanes fed), supply (moving, backed),
            layout (side-straight, side-entrance, side-exit), lanes (both, near, far)
  settings  warmup, feed_every, window ([open ticks, period] or null)
  near      the lane (0 or 1) on the inserter's side
  speed     the belt's step a tick
  own       the length of the pickup piece's lanes
  watched   the length of the watched line of each lane (the pickup piece and the lines upstream the recorder wrote)
  last      the last sample kept
  held      the held count of each sample
  lines     per sample, per lane, the stacks from the lane's end upstream, flat: position, count, position, count, ...
  feeds     [update, lane, position, count]: a stack first seen in sample update + 1, at the place it had before that
            update (its position there plus the belt's step)
  hands     [first grab, final grab, departure, delivery, size] of each delivered hand, in samples. A grab's sample is
            the first that shows the gain; the delivery's the first that shows the hand empty. The final grab is found
            from the delivery backwards. The departure is the first sample after the final grab from which the hand
            moves in every sample up to the delivery: the turn from the pickup into the swing to the sink. A move of
            the arm that a later grab or a stand follows is no departure.
  clipped   [first grab, last grab seen, held at the last sample] of a hand the trace ends in, or null. Its held counts
            and lane stocks are in the samples like any other; it has no departure.
  open      (window traces) per sample 1 where the inserter's status is not "disabled by control", else 0. The value of
            sample u is the control of update u: every gain of update u has open 1 in sample u.
"""
import collections
import json
import os
import subprocess
import sys

CAP = 26_214_400  # 25 MiB
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "recorded-sets.json"), encoding="utf-8") as _file:
    _DESCRIBED = json.load(_file)
SETS = {it["name"]: it for it in _DESCRIBED["sets"]}
# a recording made before the recorder wrote the place has none: a straight belt
LAYOUT = {None: _DESCRIBED["layouts"]["belt"], **_DESCRIBED["layouts"]}


class CutError(Exception):
    pass


def load(directory):
    meta = json.load(open(f"{directory}/oin-meta.json"))
    raw = subprocess.run(["zstd", "-dc", f"{directory}/oin-belt-pickups.jsonl.zst"], capture_output=True, text=True, check=True).stdout
    return meta, [json.loads(line) for line in raw.splitlines() if line]


def units(position):
    whole = round(position * 256)
    if abs(position * 256 - whole) > 0.01: raise CutError(f"a position {position} off the 1/256 grid")
    return whole


def lines_of(cell, own):
    """Both lanes of one sample: [(position, count, id)] from the lane's end upstream. cell[3], cell[4]: the pickup
    piece's lanes; cell[5], cell[6]: the lines upstream, their positions counted on from 0."""
    out = []
    for lane in (0, 1):
        stacks = [(units(s[0]), s[1], s[2]) for s in cell[3 + lane]] + [(units(s[0]) + own[lane], s[1], s[2]) for s in cell[5 + lane]]
        out.append(sorted(stacks))
    return out


def hands_of(held, hand_at):
    """The delivered hands and the clipped one of a held series; hand_at[s]: the hand's place in sample s."""
    hands, grabs = [], []
    for s in range(1, len(held)):
        if held[s] > held[s - 1]: grabs.append(s)
        elif held[s] < held[s - 1]:
            if held[s] != 0: raise CutError(f"a hand that drops a part of what it holds at sample {s}")
            if not grabs: raise CutError(f"a delivery at sample {s} with no grab seen")
            departure = s
            while departure - 1 > grabs[-1] and hand_at[departure - 1] != hand_at[departure - 2]: departure -= 1
            hands.append([grabs[0], grabs[-1], departure, s, held[s - 1]])
            grabs = []
    return hands, ([grabs[0], grabs[-1], held[-1]] if grabs else None)


def last_sample(name, job, held):
    last = SETS[name]["last"]
    if isinstance(last, int): return last
    for s in range(1, len(held)):
        if held[s] < held[s - 1]: return min(s + last["after_first_delivery"], last["at_most"])
    raise CutError(f"no delivery in a {name} recording")


def cut_cell(name, game, meta, ticks, index):
    job, cm = meta["job"], meta["cells"][index]
    if meta["base"] != "2.1.24": raise CutError(f"game {meta['base']}")
    rows = [t["c"][index] for t in ticks if t["t"] >= 0]
    if [t["t"] for t in ticks if t["t"] >= 0][:2] != [0, 1]: raise CutError("samples do not start at 0")
    last = last_sample(name, job, [r[0] for r in rows])
    if len(rows) <= last: raise CutError(f"{len(rows)} samples, {last + 1} needed")
    rows = rows[:last + 1]
    speed = units(cm["belt_speed"])
    own = [units(x) for x in cm["line_length"]]
    chain = cm.get("chain_length") or [[1], [1]]
    watched = [own[lane] + sum(units(x) for x in chain[lane]) for lane in (0, 1)]
    near = 1 if cm["position"]["y"] > cm["belt_position"]["y"] else 0
    held = [r[0] for r in rows]
    samples = [lines_of(r, own) for r in rows]
    feeds = []
    for u in range(last):
        gain, lost = held[u + 1] - held[u], 0
        for lane in (0, 1):
            before = {s[2]: s for s in samples[u][lane]}
            after = {s[2]: s for s in samples[u + 1][lane]}
            for sid, s in after.items():
                if sid not in before:
                    if s[0] + speed < watched[lane]: raise CutError(f"a stack first seen inside the watched line at sample {u + 1}")
                    feeds.append([u, lane, s[0] + speed, s[1]])
                elif s[1] < before[sid][1]: lost += before[sid][1] - s[1]
                elif s[1] > before[sid][1]: raise CutError(f"a stack that grew at sample {u + 1}")
            if gain > 0:
                # a stack the hand emptied is gone from the line; one that left the line's end on a moving belt is not a loss
                for sid, s in before.items():
                    if sid not in after and (job["supply"] == "backed" or s[0] - speed >= 0): lost += s[1]
        if gain > 0 and lost < gain: raise CutError(f"a gain of {gain} at sample {u + 1} with {lost} lost from the watched lines")
    hands, clipped = hands_of(held, [(r[1], r[2]) for r in rows])
    fed = job["lanes"]
    trace = {
        "id": f"{name}/{game}/{index}",
        "key": {"kind": cm["kind"], "quality": cm["quality"], "hand": cm["target_pickup_count"], "belt": job["belt"], "stack": job["stack"],
                "supply": job["supply"], "layout": LAYOUT[job.get("at")], "lanes": "both" if len(fed) == 2 else "near" if fed[0] - 1 == near else "far"},
        "settings": {"warmup": job["warmup"], "feed_every": job.get("feed_every") or 1, "window": job.get("window")},
        "near": near, "speed": speed, "own": own, "watched": watched, "last": last, "held": held,
        "lines": [[[x for s in lane for x in s[:2]] for lane in sample] for sample in samples],
        "feeds": feeds, "hands": hands, "clipped": clipped,
    }
    if cm["target_pickup_count"] != cm["hand"]: raise CutError(f"the hand {cm['target_pickup_count']} is not the hand asked, {cm['hand']}")
    if job.get("window"):
        trace["open"] = [r[8] for r in rows]
        for u in range(last):
            if held[u + 1] > held[u] and rows[u][8] != 1: raise CutError(f"a gain in update {u} with the control closed in sample {u}")
    complete(name, trace)
    return trace


def complete(name, trace):
    """The completion rule of the trace's set"""
    deliveries = len(trace["hands"])
    key, feed_every = trace["key"], trace["settings"]["feed_every"]
    if not isinstance(SETS[name]["last"], int):
        ok = deliveries >= 1 and trace["hands"][0][4] == key["hand"]
    elif feed_every > 1 and key["kind"] == "inserter" and key["quality"] == "normal" and key["hand"] > 1:
        ok = deliveries == (1 if key["stack"] == 4 and feed_every in (21, 22, 25) else 0)
    else:
        ok = deliveries >= 5
    if not ok: raise CutError(f"{trace['id']}: {deliveries} deliveries, not complete for {name}")


def compressed(text):
    return subprocess.run(["zstd", "-19", "-q", "-c"], input=text.encode(), capture_output=True, check=True).stdout


def self_test():
    """Hand-made held series and hand places for the departure marker and the clipped hand"""
    rest, lane, far, mid, sink = (0.0, -1.0), (-0.4, -0.76), (-0.44, -1.23), (-1.0, -0.5), (0.0, 1.2)
    failures = []
    def check(name, got, want):
        print("ok  " if got == want else "FAIL", name, "" if got == want else f"{got} != {want}")
        if got != want: failures.append(name)
    # a hand that takes 4, 4, goes back to rest with 8, takes 4, 4 again and then swings: the move at sample 3 is no departure
    held = [0, 4, 8, 8, 8, 8, 8, 12, 16, 16, 16, 16, 0, 0]
    at = [rest, lane, far, rest, rest, rest, rest, lane, far, mid, (-1.2, -0.1), (-0.9, 0.7), sink, mid]
    check("a move back toward the pickup is no departure", hands_of(held, at), ([[1, 8, 9, 12, 16]], None))
    # the hand stands a sample after its final grab, then swings
    held = [0, 4, 4, 4, 4, 0]
    at = [rest, lane, lane, mid, (-0.9, 0.7), sink]
    check("a stand after the final grab: the departure is the first sample of the unbroken move", hands_of(held, at), ([[1, 1, 3, 5, 4]], None))
    # the hand goes back to rest after its final grab, stands there, then swings
    held = [0, 4, 4, 4, 4, 4, 0]
    at = [rest, lane, rest, rest, mid, (-0.9, 0.7), sink]
    check("a move to rest and a stand after the final grab: the departure is the swing", hands_of(held, at), ([[1, 1, 4, 6, 4]], None))
    # the trace ends in a hand: grabs seen, no delivery
    held = [0, 4, 8, 8, 0, 0, 4, 8]
    at = [rest, lane, far, mid, sink, rest, lane, far]
    check("a hand the trace ends in is clipped, with no departure", hands_of(held, at), ([[1, 2, 3, 4, 8]], [6, 7, 8]))
    held = [0, 4, 8, 8, 8]
    at = [rest, lane, far, mid, (-0.9, 0.7)]
    check("a clipped hand that has left the pickup has no departure either", hands_of(held, at), ([], [1, 2, 8]))
    try:
        hands_of([0, 4, 2], [rest, lane, sink]); check("a part drop is refused", False, True)
    except CutError: check("a part drop is refused", True, True)
    sys.exit(1 if failures else 0)


def main():
    if "--self-test" in sys.argv: self_test()
    argv, chosen = [a for a in sys.argv[1:] if a != "--check"], list(SETS)
    if "--set" in argv:
        at = argv.index("--set")
        chosen = argv[at + 1:at + 2]
        del argv[at:at + 2]
        if not chosen or chosen[0] not in SETS: sys.exit(f"--set takes one of {', '.join(SETS)}")
    if len(argv) != 2: sys.exit(__doc__)
    source, target = argv
    files, sizes, counts = {}, collections.Counter(), collections.Counter()
    for name in chosen:
        folder = SETS[name]["recordings"]
        for game in sorted(os.listdir(f"{source}/{folder}")):
            meta, ticks = load(f"{source}/{folder}/{game}")
            traces = [cut_cell(name, game, meta, ticks, index) for index in range(len(meta["cells"]))]
            body = compressed(json.dumps({"game": meta["base"], "recorder": meta["mods"].get("clock-generator-recorder"), "traces": traces}, separators=(",", ":")))
            files[f"{name}/{game}.json.zst"] = body
            sizes[name] += len(body); counts[name] += len(traces)
    for name in chosen: print(f"{name}: {counts[name]} traces, {sizes[name]} bytes")
    others = sum(os.path.getsize(f"{target}/{name}/{file}") for name in SETS if name not in chosen and os.path.isdir(f"{target}/{name}")
                 for file in os.listdir(f"{target}/{name}"))
    total = sum(sizes.values()) + others
    print(f"total: {total} bytes, cap {CAP}")
    expected = {name: SETS[name]["traces"] for name in chosen}
    if {name: counts[name] for name in chosen} != expected: sys.exit(f"the sets hold {dict(counts)}, not {expected}")
    if total > CAP: sys.exit(f"over the cap of {CAP} bytes: nothing written")
    if "--check" in sys.argv: return
    for path, body in files.items():
        os.makedirs(os.path.dirname(f"{target}/{path}"), exist_ok=True)
        open(f"{target}/{path}", "wb").write(body)


if __name__ == "__main__":
    main()
