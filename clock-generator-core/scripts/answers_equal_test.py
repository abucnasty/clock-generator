"""The self-test of answers_equal.py (temporary, with it): real answers of the core (answers_equal_samples.jsonl, four
runs of the gates' dumps), each broken once, are reported at the broken place; an answer with every object's members in
another order is equal; and the rule's edge cases.

    python3 -I answers_equal_test.py
"""
import json
import math
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from answers_equal import answers_differ  # noqa: E402

SAMPLES = [json.loads(line) for line in (HERE / "answers_equal_samples.jsonl").read_text(encoding="utf-8").splitlines()]


def places(value, at="$"):
    """Every (path, holder, key, value) of a parsed answer, depth first"""
    if isinstance(value, dict):
        for key, item in value.items():
            yield f"{at}.{key}", value, key, item
            yield from places(item, f"{at}.{key}")
    elif isinstance(value, list):
        for k, item in enumerate(value):
            yield f"{at}[{k}]", value, k, item
            yield from places(item, f"{at}[{k}]")


def broken(text, pick, change):
    """The answer with the first place `pick` accepts changed; the new text and the place's path (None where none is)"""
    value = json.loads(text)
    for at, holder, key, item in places(value):
        if pick(holder, key, item):
            change(holder, key, item)
            return json.dumps(value), at
    return None, None


def reordered(value):
    if isinstance(value, dict):
        return {key: reordered(value[key]) for key in reversed(list(value))}
    if isinstance(value, list):
        return [reordered(item) for item in value]
    return value


def is_double(item):
    return isinstance(item, float) and math.isfinite(item) and item != int(item)


def is_number(item):
    return isinstance(item, (int, float)) and not isinstance(item, bool)


class Breaks(unittest.TestCase):
    def check(self, pick, change, where=lambda at: at):
        """Each sample broken by `change` at its first `pick` place differs there; at least one sample has such a place"""
        hits = 0
        for sample in SAMPLES:
            text, at = broken(sample["answer"], pick, change)
            if text is None:
                continue
            hits += 1
            found = answers_differ(sample["answer"], text)
            self.assertIsNotNone(found, f"{sample['holds']}: not reported")
            self.assertTrue(found.startswith(where(at) + ":") or found.startswith(where(at) + "."), f"{sample['holds']}: {found} (broken at {at})")
        self.assertGreater(hits, 0)

    def test_each_sample_is_equal_to_itself(self):
        for sample in SAMPLES:
            self.assertIsNone(answers_differ(sample["answer"], sample["answer"]))

    def test_a_double_off_in_the_last_place(self):
        def up(holder, key, item):
            holder[key] = math.nextafter(item, math.inf)
        self.check(lambda h, k, item: is_double(item), up)

    def test_zero_for_minus_zero(self):
        def minus(holder, key, item):
            holder[key] = {"~": "-0"}
        self.check(lambda h, k, item: is_number(item) and item == 0, minus)

    def test_a_missing_member(self):
        def drop(holder, key, item):
            del holder[key]
        # a member of a nested object (not a marker)
        pick = lambda holder, key, item: isinstance(holder, dict) and len(holder) > 1 and "~" not in holder and not isinstance(key, int) and holder is not None
        for sample in SAMPLES:
            value = json.loads(sample["answer"])
            nested = [(at, h, k) for at, h, k, _ in places(value) if at.count(".") >= 3 and pick(h, k, None)]
            self.assertTrue(nested, sample["holds"])
            at, holder, key = nested[0]
            del holder[key]
            self.assertEqual(answers_differ(sample["answer"], json.dumps(value)), f"{at}: only in a", sample["holds"])

    def test_two_array_entries_swapped(self):
        hits = 0
        for sample in SAMPLES:
            value = json.loads(sample["answer"])
            for at, holder, key, item in places(value):
                if isinstance(item, list) and len(item) >= 2 and json.dumps(item[0]) != json.dumps(item[1]):
                    item[0], item[1] = item[1], item[0]
                    found = answers_differ(sample["answer"], json.dumps(value))
                    self.assertIsNotNone(found)
                    self.assertTrue(found.startswith(f"{at}[0]") or found.startswith(f"{at}[1]"), f"{found} (swapped at {at})")
                    hits += 1
                    break
        self.assertEqual(hits, len(SAMPLES))

    def test_every_object_reordered_is_equal(self):
        for sample in SAMPLES:
            value = json.loads(sample["answer"])
            text = json.dumps(reordered(value))
            self.assertNotEqual(text, json.dumps(value))
            self.assertIsNone(answers_differ(sample["answer"], text), sample["holds"])


class Rule(unittest.TestCase):
    def differ(self, a, b):
        return answers_differ(a, b)

    def test_numbers_are_doubles(self):
        self.assertIsNone(self.differ('{"a":5}', '{"a":5.0}'))
        self.assertIsNone(self.differ('[9007199254740993]', '[9007199254740992]'))
        self.assertEqual(self.differ('[0.1]', '[0.10000000000000002]'), "$[0]: 0.1 against 0.10000000000000002")

    def test_minus_zero(self):
        self.assertIsNotNone(self.differ('[0]', '[{"~":"-0"}]'))
        self.assertIsNotNone(self.differ('[0.0]', '[-0.0]'))
        self.assertIsNone(self.differ('[{"~":"-0"}]', '[-0.0]'))

    def test_markers(self):
        self.assertIsNone(self.differ('[{"~":"NaN"},{"~":"+Inf"},{"~":"-Inf"}]', '[{"~":"NaN"},{"~":"+Inf"},{"~":"-Inf"}]'))
        self.assertIsNotNone(self.differ('[{"~":"+Inf"}]', '[{"~":"-Inf"}]'))
        # undefined is a value: a member holding it is not an absent member, nor null
        self.assertEqual(self.differ('{"a":{"~":"u"}}', '{}'), "$.a: only in a")
        self.assertIsNotNone(self.differ('{"a":{"~":"u"}}', '{"a":null}'))
        self.assertIsNotNone(self.differ('{"~map":[[1,2],[3,4]]}', '{"~map":[[3,4],[1,2]]}'))
        self.assertIsNone(self.differ('{"~x":1}', '{"~x":1.0}'))
        with self.assertRaises(ValueError):
            self.differ('{"~":"q"}', '{"~":"q"}')
        with self.assertRaises(ValueError):
            self.differ('{"~live":"Map"}', '{"~live":"Map"}')

    def test_kinds(self):
        self.assertIsNotNone(self.differ('[true]', '[1]'))
        self.assertIsNotNone(self.differ('[null]', '[false]'))
        self.assertIsNotNone(self.differ('["1"]', '[1]'))

    def test_objects_by_key(self):
        self.assertIsNone(self.differ('{"a":1,"b":{"c":[1,{"d":2,"e":3}]}}', '{"b":{"c":[1,{"e":3,"d":2}]},"a":1}'))
        # a key given twice holds its last value, as JSON.parse reads it
        self.assertIsNone(self.differ('{"a":1,"a":2}', '{"a":2}'))
        self.assertIsNotNone(self.differ('{"a":1,"a":2}', '{"a":1}'))

    def test_bare_constants_are_refused(self):
        for text in ("[NaN]", "[Infinity]", "[-Infinity]"):
            with self.assertRaises(ValueError):
                self.differ(text, text)


if __name__ == "__main__":
    unittest.main()
