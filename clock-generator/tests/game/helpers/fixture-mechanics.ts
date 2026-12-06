import fs from "fs";
import path from "path";
import {expect} from "vitest";
import {Config} from "../../../src/config";
import {loadConfigFromFile} from "../../../src/config/loader";
import {withEveryLaneEnd} from "../../../src/entities/traits/lane-ends";
import {GameFixturePaths} from "./fixture-paths";
import {configAtSpeed, FixtureBeltSpeed} from "./belt-speed-fixtures";
import {KnownDifferences, NativeRunSummary, runHolds} from "../builds/clock-controls";

/**
 * Helpers for the unit tests of the fixture families: the documented mechanic of a family, run in the simulator on the
 * family's fixture config and compared with the figures recorded in the game. No generation search, no Factorio. The
 * pattern for a family is in the fixture-units TEMPLATE; the first user is belt-pickup-clock-mechanics.test.ts.
 */

export type PickupGeometry = "straight-belt" | "underground-entrance" | "underground-exit";
export const PICKUP_GEOMETRIES: readonly PickupGeometry[] = ["straight-belt", "underground-entrance", "underground-exit"];
export type PickupIngredient = "accumulator" | "supercapacitor" | "same-item";
export const PICKUP_INGREDIENTS: readonly PickupIngredient[] = ["accumulator", "supercapacitor", "same-item"];

/** The recorded figures of a fixture folder (`speed-expectations.json`, `phase-expectations.json`, ...), by case name */
export function readFixtureFigures<T>(fixtureDir: string, file: string): Record<string, T> {
    return JSON.parse(fs.readFileSync(path.join(fixtureDir, file), "utf8"));
}

/**
 * The different-items side pickup fixture at one belt tier, geometry and supply, taking only `ingredient` (for
 * `same-item`: both lanes carry the accumulator). The config the belt speed coverage game test records in the game.
 */
export async function sidePickupConfig(speed: FixtureBeltSpeed, geometry: PickupGeometry, backed: boolean,
    ingredient: PickupIngredient): Promise<Config> {
    const config = withEveryLaneEnd(await loadConfigFromFile(path.join(GameFixturePaths.DIFFERENT_ITEMS, "config.json")), backed ? "dead_end" : "infinite");
    configAtSpeed(config, speed);
    const input = config.inserters.find(inserter => inserter.source.type === "belt")!;
    if (input.source.type !== "belt") throw new Error("expected a belt input");
    input.source.pickup_length = geometry === "straight-belt" ? 1 : 0.5;
    input.source.pickup_layout = geometry === "straight-belt" ? "side-straight" : geometry === "underground-entrance" ? "side-entrance" : "side-exit";
    const wanted = ingredient === "same-item" ? "accumulator" : ingredient;
    input.filters = [wanted];
    if (ingredient === "same-item") config.belts.find(belt => belt.id === input.source.id)!.lanes.forEach(lane => {lane.ingredient = wanted;});
    return config;
}

/**
 * The ticks, counted from the first, on which the belt-fed input inserter takes stacks until its hand is full, as
 * `"0,1,2,3"`: one pattern per starting lane phase of a moving belt (the eight the game starts a pickup tile in), one
 * for a backed-up belt. The simulator's answer to the "patterns" the game records per case.
 */
/** Whether every lane of the belt the input inserter takes from states a dead end: the belt is backed up */
const RUN_BOUNDS = {window: 3600, baseline: 3600, maxBaseline: 36_000, cap: 54_000};

export function inputLanesAreDeadEnds(config: Config): boolean {
    const input = config.inserters.find(inserter => inserter.source.type === "belt");
    const belt = input && config.belts.find(it => it.id === input.source.id);
    return belt !== undefined && belt.lanes.every(lane => (lane as {lane_end?: {kind: string}}).lane_end?.kind === "dead_end");
}
/**
 * What a run under the protocol timed in game ticks states about itself, checked without the game: it ran the pinned clock
 * at the target's share, over the protocol's window, and its steps follow each other within the bounds: steady state, the
 * baseline after it, each disturbance after the step before it, released when the output fell and recovered after that.
 */
export function expectRunIsConsistent(native: NativeRunSummary, pin: {period: number; expected: number}, targetItemsPerSecond: number) {
    expect(native.protocol).toBe("trailing-minute");
    expect(native.period, "the game was recorded on the pinned period").toBe(pin.period);
    expect(native.target, "the target's share the build is asked for").toBe(targetItemsPerSecond);
    // the run keeps its target to a millionth (34.285714 for 240/7): its output a window cycle is the pin's to a thousandth
    expect(Math.round(native.target * native.period / 60 * 1e3) / 1e3, "the pinned output per period is the target's").toBe(Math.round(pin.expected * 1e3) / 1e3);
    expect(native.window).toBe(RUN_BOUNDS.window);
    expect(native.expected, "the window holds the target rate over it").toBe(Math.round(native.target * native.window / 60 * 1e6) / 1e6);
    expect(native.ended).toBeLessThanOrEqual(RUN_BOUNDS.cap);
    if (native.steady === null) return;
    expect(native.steady).toBeGreaterThanOrEqual(native.window);
    const baseline = native.baseline;
    if (!baseline) return;
    expect(baseline.ticks).toBeGreaterThanOrEqual(RUN_BOUNDS.baseline);
    expect(baseline.ticks).toBeLessThanOrEqual(RUN_BOUNDS.maxBaseline);
    expect(baseline.expected).toBe(native.expected * baseline.ticks / native.window);
    expect(baseline.min).toBeLessThanOrEqual(baseline.max);
    expect(baseline.held, "held: the trailing window never fell below the target in the baseline").toBe(baseline.min >= native.expected);
    let after = native.steady + baseline.ticks;
    for (const disturbance of native.disturbances) {
        expect(disturbance.start, `${disturbance.kind}: starts after the step before it`).toBe(after);
        if (disturbance.drop !== undefined) expect(disturbance.release, `${disturbance.kind}: released when the output fell`).toBe(disturbance.drop);
        if (disturbance.recovered === undefined) break;
        expect(disturbance.recovered).toBeGreaterThan(disturbance.release!);
        after = disturbance.recovered;
    }
}

/**
 * What a run says of the selection it was recorded on, as each family's generation test checks it: a clock the generator calls
 * stable holds its target and recovers from every disturbance in the game; a run under the selection's own supply that misses
 * the target over its baseline has the generator's own holds verdict false. A rule named in `known` (the entry's
 * known_differences) is not asserted; every other one is.
 */
export function expectRunAgreesWithSelection(name: string, native: NativeRunSummary, selected: {verdict: string; holds: boolean},
    recordedUnderOwnSupply = true, known?: KnownDifferences) {
    const drained = native.stock && !native.stock.holds ? `; output stock ${native.stock.end} at the end, below the baseline's lowest ${native.stock.lowest}` : "";
    if (selected.verdict === "stable") expect(runHolds(native, known), `${name}: a stable clock holds and recovers in the game (${native.result}${drained})`).toBe(true);
    if (recordedUnderOwnSupply && native.baseline?.meets !== true) {
        expect(selected.holds, `${name}: the run misses the target over its baseline: the generator has to see that itself`).toBe(false);
    }
}
