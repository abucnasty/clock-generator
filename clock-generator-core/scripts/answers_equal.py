"""Whether two answers of the core are the same value. Temporary: it goes when the TypeScript simulator goes.

    python3 -I answers_equal.py <answer a> <answer b>        two files of one answer text each
    python3 -I answers_equal.py --lines <file a> <file b>    two files of lines `<job>TAB<seq>TAB<answer text>`, the same
                                                             runs in the same order
Prints `equal` or the first difference by its path (with --lines the counts and the first differences); exits 0 only
when every answer is equal.

The rule is how the generator reads an answer: JSON.parse, then the run codec's markers revived
(clock-generator/src/crafting/plan/run-corpus.ts).
- A number is a double, as JSON.parse reads it (5 and 5.0 are the same), compared bit for bit: 0 and -0 differ.
- A marker is what it stands for: {"~":"-0"} -0, {"~":"NaN"} NaN (all NaN the same), {"~":"+Inf"} and {"~":"-Inf"}
  the infinities, {"~":"u"} undefined (a member that holds undefined is not an absent member), {"~map":[...]} and
  {"~set":[...]} a Map and a Set in their order, {"~fn":...} a function. Another marker, or {"~live":...}, is refused.
- Strings, booleans and null by kind and value; arrays by position; objects by key, in any order. A key given twice
  holds its last value, as JSON.parse reads it. A bare NaN or Infinity is not JSON and is refused.
"""
import json
import math
import sys


class Marked:
    """A value of a marker that is no double: undefined, a Map, a Set or a function"""
    __slots__ = ("kind", "items")

    def __init__(self, kind, items=None):
        self.kind, self.items = kind, items


UNDEFINED = Marked("undefined")
NUMBERS = {"-0": -0.0, "NaN": math.nan, "+Inf": math.inf, "-Inf": -math.inf}
MARKERS = {"~", "~map", "~set", "~fn", "~live"}


def _object(pairs):
    members = dict(pairs)
    if len(members) != 1:
        return members
    (key, entry), = members.items()
    if key not in MARKERS:
        return members
    if key == "~" and isinstance(entry, str) and (entry == "u" or entry in NUMBERS):
        return UNDEFINED if entry == "u" else NUMBERS[entry]
    if key in ("~map", "~set") and isinstance(entry, list):
        return Marked(key[1:], entry)
    if key == "~fn":
        return Marked("fn")
    raise ValueError(f"a marker that cannot be read: {json.dumps({key: entry}, default=_shown)[:80]}")


def _refused(name):
    raise ValueError(f"{name} is not JSON")


def read(text):
    """An answer's value: numbers as doubles, the markers revived"""
    return json.loads(text, object_pairs_hook=_object, parse_float=float, parse_int=float, parse_constant=_refused)


def _shown(x):
    if isinstance(x, Marked):
        return x.kind
    if isinstance(x, float) and (x != x or x in (math.inf, -math.inf) or (x == 0 and math.copysign(1, x) < 0)):
        return repr(x)
    return json.dumps(x)[:80]


def first_difference(a, b, at="$"):
    """The first difference of two values by its path, or None where they are equal"""
    if type(a) is not type(b):
        return f"{at}: {_shown(a)} against {_shown(b)}"
    if type(a) is float:
        same = (a == b and (a != 0 or math.copysign(1, a) == math.copysign(1, b))) or (a != a and b != b)
        return None if same else f"{at}: {_shown(a)} against {_shown(b)}"
    if type(a) is list:
        for k in range(min(len(a), len(b))):
            x, y = a[k], b[k]
            if type(x) is float and type(y) is float and x == y and x != 0:
                continue
            found = first_difference(x, y, f"{at}[{k}]")
            if found:
                return found
        return None if len(a) == len(b) else f"{at}: length {len(a)} against {len(b)}"
    if type(a) is dict:
        for key in a:
            if key not in b:
                return f"{at}.{key}: only in a"
        for key in b:
            if key not in a:
                return f"{at}.{key}: only in b"
        for key in a:
            found = first_difference(a[key], b[key], f"{at}.{key}")
            if found:
                return found
        return None
    if type(a) is Marked:
        if a.kind != b.kind:
            return f"{at}: {a.kind} against {b.kind}"
        return first_difference(a.items, b.items, f"{at}<{a.kind}>") if a.items is not None else None
    return None if a == b else f"{at}: {_shown(a)} against {_shown(b)}"


def answers_differ(text_a, text_b):
    """The first difference of two answer texts, or None where they are equal"""
    return first_difference(read(text_a), read(text_b))


def _lines(path_a, path_b):
    counts = {"runs": 0, "equal": 0, "differ": 0}
    with open(path_a, encoding="utf-8") as fa, open(path_b, encoding="utf-8") as fb:
        for line_a, line_b in zip(fa, fb):
            job_a, seq_a, text_a = line_a.rstrip("\n").split("\t", 2)
            job_b, seq_b, text_b = line_b.rstrip("\n").split("\t", 2)
            if (job_a, seq_a) != (job_b, seq_b):
                print(f"the runs are not the same: {job_a} {seq_a} against {job_b} {seq_b}")
                return 1
            counts["runs"] += 1
            try:
                found = answers_differ(text_a, text_b)
            except ValueError as error:
                found = f"cannot be read: {error}"
            if found is None:
                counts["equal"] += 1
            else:
                counts["differ"] += 1
                if counts["differ"] <= 10:
                    print(f"{job_a} seq {seq_a}: {found}")
        rest = (fa.readline(), fb.readline())
    if any(rest):
        print(f"one file has more runs: {'a' if rest[0] else 'b'}")
        return 1
    print(f"runs {counts['runs']}, equal {counts['equal']}, differ {counts['differ']}")
    return 0 if counts["differ"] == 0 else 1


def main(argv):
    if len(argv) == 4 and argv[1] == "--lines":
        return _lines(argv[2], argv[3])
    if len(argv) != 3:
        print(__doc__)
        return 2
    with open(argv[1], encoding="utf-8") as fa, open(argv[2], encoding="utf-8") as fb:
        found = answers_differ(fa.read(), fb.read())
    print(found or "equal")
    return 0 if found is None else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
