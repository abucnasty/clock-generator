#!/usr/bin/env python3
"""cut-fixture.py <recordings folder> <output folder> [--check] [--set <name> | --games]

Cuts the belt-pickup recordings of every inserter kind (README.md: how they are recorded) into the traces the core
replay reads (tests/core/replays/belt-pickup-kinds.test.ts). recorded-sets.json beside this script describes the sets.
<recordings folder> holds one folder per set (its "recordings"), each with one folder per game (oin-meta.json,
oin-belt-pickups.jsonl.zst). --set cuts one set, needs no other set's recordings and leaves the other sets' files alone.
Writes <output folder>/<set>/<game>.json.zst, one file per game, and prints the bytes of each set and their sum. Over
the cap (with --set, the files of the other sets in <output folder> count too) it stops with exit code 1 before it
writes anything. --games cuts games of no set yet: <recordings folder> holds the folders of the games themselves, each trace
keeps the samples of the matrix, and the files go to <output folder>/new. --check cuts and counts only. --self-test (alone) runs the
hand-made checks of the departure marker and the clipped hand.

A recording's sample t shows the game after its update t - 1; the inserter is let go at sample 0, so update 0 is its
first. A trace keeps samples 0 to `last`. Positions are in 1/256 tile from the end of the pickup piece's lane, counted
down to 0; the lines upstream of the pickup piece follow on.

A trace:
  id        <set>/<game>/<cell>
  key       kind, quality, hand, belt, stack (the belt stack size of the lanes fed), supply (moving, backed),
            layout (the generator's name of the place: "layouts" in recorded-sets.json), lanes (both, near, far, two-items)
  settings  warmup, feed_every, window ([open ticks, period] or null), and mirrored (true) where the game mirrored
            its inserters
  near      the preferred lane (0 or 1), as the generator's configuration names it. Beside the belt it is the lane on the
            inserter's side; in line with the belt lane 1, for a mirrored inserter lane 2; at a bend always lane 1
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

A trace of two items, one on each lane, has these too (its sink is a machine that takes both and never crafts):
  items     the item of each lane
  sink      the machine and its recipe
  keep      [lane, ticks kept, period]: the lane whose item the script leaves in the machine for a time, or null
  in_hand   per sample the lane whose item the hand holds, null for an empty hand
  in_sink   per sample what the machine holds of each lane's item, before the script empties it
  kept      per sample 1 where the script left the item of the keep's lane in the machine before the next update, else 0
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


def two_items_of(job, rows):
    """The fields that only a trace of two items has. It checks them against each other: a hand holds one item from its
    first grab to its delivery, and the machine holds what the hands brought since the script last emptied it."""
    keep = job.get("keep")
    in_hand = [r[7] - 1 if r[7] else None for r in rows]
    in_sink, kept = [[r[8], r[9]] for r in rows], [r[10] for r in rows]
    for s, row in enumerate(rows):
        if (row[0] > 0) != (in_hand[s] is not None): raise CutError(f"a hand of {row[0]} with the item {row[7]} at sample {s}")
        if kept[s] != int(bool(keep) and s % keep[2] < keep[1]): raise CutError(f"an item kept against the plan at sample {s}")
        if s == 0:
            if in_sink[s] != [0, 0]: raise CutError("a machine that is not empty at the release")
            continue
        if row[0] and rows[s - 1][0] and in_hand[s] != in_hand[s - 1]: raise CutError(f"a hand that changes its item at sample {s}")
        expected = [in_sink[s - 1][lane] if kept[s - 1] and keep[0] - 1 == lane else 0 for lane in (0, 1)]
        if row[0] < rows[s - 1][0]: expected[in_hand[s - 1]] += rows[s - 1][0]
        if in_sink[s] != expected: raise CutError(f"a machine that holds {in_sink[s]} at sample {s}, not {expected}")
    return {"items": job["items"], "sink": {"machine": job["machine"], "recipe": job["recipe"]}, "keep": [keep[0] - 1, keep[1], keep[2]] if keep else None,
            "in_hand": in_hand, "in_sink": in_sink, "kept": kept}


def preferred_lane(job, cell):
    """0 or 1: the lane the generator's configuration names as the one the inserter takes from first"""
    layout = LAYOUT[job.get("at")]
    if layout.startswith("side-"): return 1 if cell["position"]["y"] > cell["belt_position"]["y"] else 0
    if cell["mirrored"] != bool(job.get("mirrored")): raise CutError("an inserter mirrored against the plan")
    if layout.startswith("bend-"): return 0
    return 1 if cell["mirrored"] else 0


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
    near = preferred_lane(job, cm)
    held = [r[0] for r in rows]
    samples = [lines_of(r, own) for r in rows]
    feeds = []
    for u in range(last):
        gain, lost = held[u + 1] - held[u], [0, 0]
        for lane in (0, 1):
            before = {s[2]: s for s in samples[u][lane]}
            after = {s[2]: s for s in samples[u + 1][lane]}
            for sid, s in after.items():
                if sid not in before:
                    if s[0] + speed < watched[lane]: raise CutError(f"a stack first seen inside the watched line at sample {u + 1}")
                    feeds.append([u, lane, s[0] + speed, s[1]])
                elif s[1] < before[sid][1]: lost[lane] += before[sid][1] - s[1]
                elif s[1] > before[sid][1]: raise CutError(f"a stack that grew at sample {u + 1}")
            if gain > 0:
                # a stack the hand emptied is gone from the line; one that left the line's end on a moving belt is not a loss
                for sid, s in before.items():
                    if sid not in after and (job["supply"] == "backed" or s[0] - speed >= 0): lost[lane] += s[1]
        # of two items only the lane of the item in the hand can have given it
        given = lost[rows[u + 1][7] - 1] if job.get("items") and gain > 0 else sum(lost)
        if gain > 0 and given < gain: raise CutError(f"a gain of {gain} at sample {u + 1} with {given} lost from the watched lines")
    hands, clipped = hands_of(held, [(r[1], r[2]) for r in rows])
    fed = job["lanes"]
    trace = {
        "id": f"{name}/{game}/{index}",
        "key": {"kind": cm["kind"], "quality": cm["quality"], "hand": cm["target_pickup_count"], "belt": job["belt"], "stack": job["stack"],
                "supply": job["supply"], "layout": LAYOUT[job.get("at")], "lanes": "two-items" if job.get("items") else "both" if len(fed) == 2 else "near" if fed[0] - 1 == near else "far"},
        "settings": {"warmup": job["warmup"], "feed_every": job.get("feed_every") or 1, "window": job.get("window")},
        "near": near, "speed": speed, "own": own, "watched": watched, "last": last, "held": held,
        "lines": [[[x for s in lane for x in s[:2]] for lane in sample] for sample in samples],
        "feeds": feeds, "hands": hands, "clipped": clipped,
    }
    if job.get("mirrored"): trace["settings"]["mirrored"] = True
    if cm["target_pickup_count"] != cm["hand"]: raise CutError(f"the hand {cm['target_pickup_count']} is not the hand asked, {cm['hand']}")
    if job.get("window"):
        trace["open"] = [r[8] for r in rows]
        for u in range(last):
            if held[u + 1] > held[u] and rows[u][8] != 1: raise CutError(f"a gain in update {u} with the control closed in sample {u}")
    if job.get("items"): trace.update(two_items_of(job, rows))
    complete(name, trace)
    return trace


def deliveries_needed(trace):
    """The deliveries that a trace of a fixed length needs: five, or fewer where full lanes bring less than five hands. A
    stack takes 64/256 tile of a lane. The first hand starts empty, so a hand that the lanes fill exactly at the end is
    not counted: a hand of 16 or 15 off one lane of single items on a transport belt (75 items in 600 ticks) needs four."""
    key = trace["key"]
    if trace["settings"]["feed_every"] > 1: return 5
    lanes = 2 if key["lanes"] == "both" else 1  # of two items a hand takes one lane's
    brought = trace["last"] * trace["speed"] // 64 * key["stack"] * lanes
    return min(5, (brought - 1) // key["hand"])


def gets_one_hand(key):
    """The normal basic inserter that takes from the longer lane of a moving bend at its open side: it brings one hand and
    then catches no stack again. The longer lane is lane 1 (near) of a right bend and lane 2 (far) of a left one."""
    longer = {"bend-right-open-side": "near", "bend-left-open-side": "far"}.get(key["layout"])
    return key["kind"] == "inserter" and key["quality"] == "normal" and key["supply"] == "moving" and longer is not None and key["lanes"] in ("both", longer)


def complete(name, trace):
    """The completion rule of the trace's set"""
    deliveries = len(trace["hands"])
    key, feed_every = trace["key"], trace["settings"]["feed_every"]
    if not isinstance(SETS[name]["last"], int):
        ok = deliveries >= 1 and trace["hands"][0][4] == key["hand"]
    elif feed_every > 1 and key["kind"] == "inserter" and key["quality"] == "normal" and key["hand"] > 1:
        ok = deliveries == (1 if key["stack"] == 4 and feed_every in (21, 22, 25) else 0)
    elif gets_one_hand(key):
        ok = deliveries == 1
    else:
        ok = deliveries >= deliveries_needed(trace)
    if not ok: raise CutError(f"{trace['id']}: {deliveries} deliveries, not complete for {name}")


def compressed(text):
    return subprocess.run(["zstd", "-19", "-q", "-c"], input=text.encode(), capture_output=True, check=True).stdout


def cut_game(name, prefix, folder, game):
    """The compressed file of one game, and its number of traces"""
    meta, ticks = load(f"{folder}/{game}")
    traces = [cut_cell(name, game, meta, ticks, index) for index in range(len(meta["cells"]))]
    for index, trace in enumerate(traces): trace["id"] = f"{prefix}/{game}/{index}"
    body = json.dumps({"game": meta["base"], "recorder": meta["mods"].get("clock-generator-recorder"), "traces": traces}, separators=(",", ":"))
    return compressed(body), len(traces)


def cut_games(source, target):
    files = {game: cut_game("matrix", "new", source, game) for game in sorted(os.listdir(source))}
    for game, (body, count) in files.items(): print(f"{game}: {count} traces, {len(body)} bytes")
    if "--check" in sys.argv: return
    os.makedirs(f"{target}/new", exist_ok=True)
    for game, (body, _) in files.items(): open(f"{target}/new/{game}.json.zst", "wb").write(body)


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
    def needed(hand, lanes="far", stack=1, speed=8, feed_every=1):
        return deliveries_needed({"key": {"hand": hand, "lanes": lanes, "stack": stack}, "settings": {"feed_every": feed_every}, "speed": speed, "last": 600})
    check("one lane of single items on a transport belt brings a hand of 16 or 15 four times", [needed(16), needed(15), needed(12), needed(4)], [4, 4, 5, 5])
    check("two items: a hand takes one lane's", [needed(16, "two-items"), needed(12, "two-items")], [4, 5])
    check("both lanes, larger stacks, a faster belt and a sparse lane need five", [needed(16, "both"), needed(16, stack=2), needed(16, speed=16), needed(16, feed_every=20)], [5, 5, 5, 5])
    def preferred(at, y=0.5, mirrored=False): return preferred_lane({"at": at, "mirrored": mirrored}, {"position": {"y": y}, "belt_position": {"y": 0.5}, "mirrored": mirrored})
    check("beside the belt the preferred lane is on the inserter's side", [preferred(None, 1.5), preferred("exit", 1.5), preferred("belt", -0.5)], [1, 1, 0])
    in_line = ("front-entrance", "front-exit", "over-hood-exit", "front-straight-end")
    check("in line with the belt it is lane 1, for a mirrored inserter lane 2", [[preferred(at, mirrored=m) for at in in_line] for m in (False, True)], [[0] * 4, [1] * 4])
    check("at a bend it is lane 1, mirrored or not", [preferred(f"bend-{turn}-{side}", y, m) for turn in ("right", "left") for side in ("upstream", "open-side", "terminal") for y in (0.5, 1.5) for m in (False, True)], [0] * 24)
    try:
        hands_of([0, 4, 2], [rest, lane, sink]); check("a part drop is refused", False, True)
    except CutError: check("a part drop is refused", True, True)
    sys.exit(1 if failures else 0)


def main():
    if "--self-test" in sys.argv: self_test()
    argv, chosen = [a for a in sys.argv[1:] if a != "--check"], list(SETS)
    if "--games" in argv:
        argv.remove("--games")
        if len(argv) != 2: sys.exit(__doc__)
        return cut_games(*argv)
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
            body, count = cut_game(name, name, f"{source}/{folder}", game)
            files[f"{name}/{game}.json.zst"] = body
            sizes[name] += len(body); counts[name] += count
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
