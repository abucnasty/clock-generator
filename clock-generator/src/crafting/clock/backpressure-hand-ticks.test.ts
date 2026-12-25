import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import path from "path";
import {beforeAll, expect, test} from "vitest";
import {Config} from "../../config";
import {loadConfigFromFile} from "../../config/loader";
import {withEveryLaneEnd} from "../../entities/traits/lane-ends";
import {OpenRange} from "../../data-types";
import {backpressureHandTicks, withWindowsAtLeast} from "./clock";
import {game_fixture_paths} from "../../../tests/game/helpers/fixture-paths";

// The front underground exit's electromagnetic plant: its input inserter takes accumulators and supercapacitors, each
// on a lane of its own, through the half tile of the exit
let config: Config;
beforeAll(async () => {config = await loadConfigFromFile(path.join(game_fixture_paths.FRONT_UNDERGROUND_EXIT, "config.json"));});

function handTicksAt(prefix: "" | "fast-" | "express-" | "turbo-", backed: boolean, layout?: {pickup_layout: "side-straight"; pickup_length: 1}) {
    const copy = withEveryLaneEnd(structuredClone(config), backed ? "dead_end" : "infinite");
    copy.belts.forEach(belt => {belt.type = `${prefix}transport-belt`;});
    const input = copy.inserters.find(inserter => inserter.source.type === "belt")!;
    if (layout && input.source.type === "belt") Object.assign(input.source, layout);
    return backpressureHandTicks(createEntityRegistryFromConfig(copy));
}

test("a belt with backpressure slower than a stack a tick names the ticks a hand takes from the lanes at rest", () => {
    expect(handTicksAt("", true)).toEqual(new Map([["inserter:2", 10]]));
    expect(handTicksAt("fast-", true)).toEqual(new Map([["inserter:2", 6]]));
});

test("none where the belt gives a stack a tick, or where it moves", () => {
    expect(handTicksAt("express-", true).size).toBe(0);
    expect(handTicksAt("turbo-", true).size).toBe(0);
    expect(handTicksAt("", true, {pickup_layout: "side-straight", pickup_length: 1}).size).toBe(0);
    expect(handTicksAt("", false).size).toBe(0);
});

test("a window shorter than a hand takes is lengthened at its end, across the period's end too; longer ones stay", () => {
    const windows = new Map([
        ["inserter:2", [OpenRange.from(1, 8), OpenRange.from(25, 46), OpenRange.from(1405, 1407)]],
        ["inserter:1", [OpenRange.from(1, 3)]],
    ]);
    const lengthened = withWindowsAtLeast(windows, new Map([["inserter:2", 10]]), 1408);
    expect(lengthened.get("inserter:2")).toEqual([OpenRange.from(0, 10), OpenRange.from(25, 46), OpenRange.from(1405, 1407)]);
    expect(lengthened.get("inserter:1")).toBe(windows.get("inserter:1"));
});

test("on a window cycle of part ticks a window lasts the ticks in every window cycle: it ends a half tick before the next whole one", () => {
    const windows = new Map([["inserter:2", [OpenRange.from(1, 8), OpenRange.from(25, 46), OpenRange.from(1405, 1407)]]]);
    // 1408.5 ticks: positions in half ticks, so a window of 10 ticks from 1 ends at 10.5; the window at the end runs on to 6
    expect(withWindowsAtLeast(windows, new Map([["inserter:2", 10]]), 1408.5).get("inserter:2"))
        .toEqual([OpenRange.from(0, 10.5), OpenRange.from(25, 46.5), OpenRange.from(1405, 1408.5)]);
});
