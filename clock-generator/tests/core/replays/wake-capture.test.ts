import path from "path";
import { expect, test } from "vitest";
import { readCommittedJson } from "../../committed-data.cjs";
import type { Config } from "../../../src/config";
import { simulateClockOnly } from "../../../src/crafting/trial/trial-long-run";
import { type SerializableClockWindows } from "../../../src/crafting/clock/clock";
import { inserterEnds } from "../../../src/crafting/wake-ups/inserter-counters";
import type { StockRecording } from "../../../src/crafting/wake-ups/machine-stock";
import { wakeUpsOfStock } from "../../../src/crafting/wake-ups/wake-ups";
import type { RunOptions } from "../../../src/crafting/plan/unclocked-run-types";
import { runClockOnBuild } from "../../../src/crafting/trial/trial-core";
import { OpenRange } from "../../../src/data-types";
import { SIMULATED_TICK_TO_CLOCK_POSITION } from "../../../src/verification/simulated-recording";
import { askingMembers } from "../core-backend";

/**
 * The wake-up captures of src/simulation/wake-capture.test.ts, read from the run's stock: the wake-ups the rule counts on
 * the inserters' states (`wakeUpsOfStock`), the switch-ons the states show, and the fuel each machine took; and for
 * metallurgic science the core's own update lists, observed through the member `wake_activations`.
 */

const FIXTURES = path.resolve(__dirname, "../../../src/crafting/fixtures");
const quiet = { log() { }, warn() { }, error() { }, debug() { } };
const DISABLED = "disabled_by_control_behavior";

interface Fixture {
    clock: { config: Config; windows: SerializableClockWindows; period: number };
    inserters: Record<string, { states: [number, string][]; woken_by_machine: number[] }>;
}

const read = <T>(file: string): T => readCommittedJson<T>(path.join(FIXTURES, file));

/** Each inserter's ticks from `from` on where its states show it switched on: disabled after the tick before, not after it */
function switchOnsOfStock(stock: StockRecording, from: number, on: (inserter_id: string, tick: number) => void): void {
    for (const { inserter_id, factorio_state: states } of stock.inserters) {
        for (let tick = Math.max(1, from); tick < states.length; tick++) {
            if (states[tick - 1] === DISABLED && states[tick] !== DISABLED) on(inserter_id, tick);
        }
    }
}

/** The positions at which the game shows each inserter switched on (as wake-capture.test.ts reads them) */
function switchOns(fixture: Fixture, id: string): number[] {
    const changes = fixture.inserters[id].states;
    return changes.flatMap(([at, state], index) => index > 0 && changes[index - 1][1] === DISABLED
        && state !== DISABLED ? [at % fixture.clock.period] : []).sort((a, b) => a - b);
}

const positions = (map: Map<string, number[]>, id: string) => [...new Set(map.get(id) ?? [])].sort((a, b) => a - b);

function observingUpdates<T>(observe: (tick: number, id: string, cause: string) => void, run: () => T): T {
    let recordings = 0;
    const result = askingMembers({ wake_activations: true }, answer => {
        if (answer.stock === undefined) return;
        recordings++;
        for (const [tick, id, cause] of answer.wake_activations) observe(tick, id, cause);
    }, run);
    expect(recordings).toBe(1);
    return result;
}

test.each([
    ["front exit onto a belt", "wake-ups-capture-2.1.24.json.zst"],
    ["two takers into chests", "wake-ups-capture-electromagnetic-science-2.1.24.json.zst"],
])("the rule on the run's states wakes the inserters of the recorded period where the game does, and the switch-ons fall where the game's do: %s", (_, file) => {
    const fixture = read<Fixture>(file);
    const { config, windows, period } = fixture.clock;
    const window_cycles = 12;
    // the last two of 12 window cycles
    const from = (window_cycles - 2) * period;
    const position = (tick: number) => (tick + SIMULATED_TICK_TO_CLOCK_POSITION) % period;
    const add = (map: Map<string, number[]>) => (id: string, tick: number) => {
        if (tick < from) return;
        (map.get(id) ?? map.set(id, []).get(id)!).push(position(tick));
    };
    const own = new Map<string, number[]>(), enabled = new Map<string, number[]>();
    const stock = observingUpdates((tick, id, cause) => {
        if (cause === "control-finish-enable-edge") add(enabled)(id, tick);
        else if (cause !== "hand-transfer") add(own)(id, tick);
    }, () => simulateClockOnly(config, windows, period, window_cycles, quiet));
    const ruled = new Map<string, number[]>(), switched_on = new Map<string, number[]>();
    wakeUpsOfStock(stock, inserterEnds(config), from, add(ruled));
    switchOnsOfStock(stock, from, add(switched_on));
    for (const id of Object.keys(fixture.inserters)) {
        expect(positions(switched_on, id), `${id} switched on`).toEqual(switchOns(fixture, id));
        expect(positions(enabled, id), `${id} activation at switch-on`).toEqual(switchOns(fixture, id));
        const game = [...fixture.inserters[id].woken_by_machine].map(tick => tick % period).sort((a, b) => a - b);
        expect(positions(own, id), `${id} by its own lists`).toEqual(game);
        expect(own.get(id) ?? []).toHaveLength(2 * game.length);
        expect(positions(ruled, id), `${id} by the rule on its states`).toEqual(game);
        // the same in each of the two window cycles
        expect(ruled.get(id) ?? []).toHaveLength(2 * game.length);
    }
});

/**
 * Ten window cycles of agricultural science recorded in Factorio (the clock 3450755e from its staged start, 84 eggs in
 * each egg machine), counted against the game's over the ten window cycles: its loop of eggs does not repeat each window cycle.
 */
test("the rule on the run's states wakes the inserters of agricultural science where the game does, and its biochambers take fuel at the game's ticks", () => {
    const fixture = read<{
        count_from: number; ticks: number; inserters: Record<string, { woken_by_machine: [number, string][] }>;
        machines: Record<string, { fuel_taken: number[] }>;
        clock: Fixture["clock"] & { sample_offset: number; first_sample: number };
    }>("wake-ups-capture-agricultural-science-2.1.24.json.zst");
    const { config, windows, period, sample_offset, first_sample } = fixture.clock;
    // the simulator's tick t is the fixture's tick t + sample_offset - first_sample
    const fixtureTick = (tick: number) => tick + sample_offset - first_sample;
    const counted = (tick: number) => tick >= fixture.count_from && tick < fixture.ticks;
    const own = new Map<string, number[]>();
    const stock = observingUpdates((tick, id, cause) => {
        const at = fixtureTick(tick);
        if (cause !== "control-finish-enable-edge" && cause !== "hand-transfer" && counted(at))
            (own.get(id) ?? own.set(id, []).get(id)!).push(at);
    }, () => simulateClockOnly(config, windows, period, Math.ceil((fixture.ticks + first_sample) / period) + 1, quiet, { warmup_window_cycles: 0 }));
    const ruled = new Map<string, number[]>();
    wakeUpsOfStock(stock, inserterEnds(config), 1, (inserter_id, at) => {
        if (counted(fixtureTick(at))) (ruled.get(inserter_id) ?? ruled.set(inserter_id, []).get(inserter_id)!).push(fixtureTick(at));
    });
    let game_all = 0, same_all = 0;
    for (const [id, { woken_by_machine }] of Object.entries(fixture.inserters)) {
        const game = woken_by_machine.map(([at]) => at).filter(counted);
        const mine = own.get(id) ?? [];
        expect(Math.abs(mine.length - game.length), `${id} own ${mine.length} game ${game.length}`).toBeLessThanOrEqual(Math.max(1, 0.03 * game.length));
        game_all += game.length;
        same_all += mine.filter(at => game.includes(at)).length;
        const rule = ruled.get(id) ?? [];
        // per inserter within 3% of the game's count (2,792 in all)
        expect(Math.abs(rule.length - game.length), `${id} rule ${rule.length} game ${game.length}`).toBeLessThanOrEqual(Math.max(1, 0.03 * game.length));
    }
    for (const id of ["inserter:3", "inserter:4", "inserter:6", "inserter:7"]) expect(own.get(id)?.length ?? 0, id).toBeGreaterThan(100);
    expect(game_all - same_all).toBeLessThanOrEqual(1);
    // every biochamber takes each fuel item at the game's tick (208 for each egg machine, 27 for each nutrient machine)
    for (const machine of stock.machines) {
        const taken = machine.fuel_taken ?? [];
        const ticks = taken.flatMap((count, at) => at > 0 && count > taken[at - 1] && counted(fixtureTick(at)) ? [fixtureTick(at)] : []);
        const game = fixture.machines[machine.machine_id];
        if (game !== undefined) expect(ticks, `${machine.machine_id} fuel taken`).toEqual(game.fuel_taken.filter(counted));
    }
    expect(stock.machines.filter(machine => fixture.machines[machine.machine_id] !== undefined)).toHaveLength(Object.keys(fixture.machines).length);
});

/**
 * Ten settled window cycles of metallurgic science recorded in Factorio (wake-ups-capture-metallurgic-science-.json.zst,
 * the clock 46085e4f), run on the core from the game's machines and hands at the first counted sample, its update list
 * observed (the member `wake_activations`, asked by name): the Activations its machines made, not a control's opening edge
 * nor a hand's transfer. Inserters 4 and 5 take ore from a backed-up turbo belt into a machine that refuses it at its
 * insertion limit: the game lets them sleep on its input list only while both lines of the belt are still (54 times each
 * in the counted ticks, woken by its craft starts and an output taken).
 */
test("the core's own update lists wake the belt-fed inserters of metallurgic science where the game does, tick for tick", async () => {
    const { loadConfigFromFile } = await import("../../../src/config/loader");
    const { config_paths } = await import("../../../src/config/config-paths");
    const fixture = read<{
        ticks: number; count_from: number; inserters: Record<string, { woken_by_machine: [number, string][] }>;
        clock: { windows: SerializableClockWindows; period: number };
        seed: { sample: number; start_stock: RunOptions["start_stock"]; start_hands: RunOptions["start_hands"]; main_clock_shift: number };
    }>("wake-ups-capture-metallurgic-science-2.1.24.json.zst");
    const config = await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45);
    const { windows, period } = fixture.clock;
    const { sample, start_stock, start_hands, main_clock_shift } = fixture.seed;
    // the core's span tick t (the stock's index of it) is the fixture's tick sample + 1 + t; its first ten ticks are left
    // out (the seed holds no lists)
    const fixtureTick = (tick: number) => tick + sample + 1;
    const counted = (at: number) => at >= fixture.count_from + 10 && at < fixture.ticks;
    const own = new Map<string, number[]>();
    let runs_with_stock = 0;
    askingMembers({ wake_activations: true }, answer => {
        // the run that records the stock: the activations by its ticks (a planning run before it records none)
        if (answer.stock === undefined) return;
        runs_with_stock++;
        for (const [tick, id, cause] of answer.wake_activations as [number, string, string][]) {
            if (cause === "control-finish-enable-edge" || cause === "hand-transfer" || !counted(fixtureTick(tick))) continue;
            (own.get(id) ?? own.set(id, []).get(id)!).push(fixtureTick(tick));
        }
    }, () => {
        // simulateClockOnly's run with `factorio_states: false`: the test reads no game state, and the core does not give
        // the game states of a run from a named start with no warm-up tick (seeded-lithium-replay.test.ts)
        const ranges = new Map(Object.entries(windows).map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))] as const));
        runClockOnBuild({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, ranges, period, quiet,
            { keep_output_buffers: true, warmup_window_cycles: 0, start_stock, start_hands, main_clock_shift,
                simulate_window_cycles: Math.ceil((fixture.ticks - sample) / period) + 1, machine_stock: true, factorio_states: false });
    });
    expect(runs_with_stock).toBe(1);
    for (const id of ["inserter:4", "inserter:5"]) {
        const game = fixture.inserters[id].woken_by_machine.map(([at]) => at).filter(counted);
        expect(game.length, id).toBe(54);
        expect(own.get(id), id).toEqual(game);
    }
});
